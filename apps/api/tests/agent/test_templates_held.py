"""#343: a template reply says the POS sales held for review on the answer's days, copying the
meta's count and money texts, both next to the figures and when the period has no counted sales."""

from functools import partial
from typing import Any
from uuid import UUID, uuid4

import pytest

from mermia_api import agent
from mermia_api.agent.templates import held_line, no_data, render
from mermia_contracts.agent import AgentRequest, AgentResponse, PendingAction, TextMsg
from mermia_contracts.db.models import MemberRole
from mermia_contracts.rpc import HeldSales, RpcEnvelope

answer = partial(agent.answer, role=MemberRole.owner)  # the role gate: test_role_gate.py

CENTRO = "705e8e51-376b-5785-adbb-405eff4e2a22"


def _held(count: int, amount: tuple[int, str], counted: tuple[int, str]) -> HeldSales:
    return HeldSales.model_validate(
        {
            "count": count,
            "amount": {"raw": amount[0], "text": amount[1]},
            "counted": {"raw": counted[0], "text": counted[1]},
        }
    )


@pytest.mark.parametrize(
    ("held", "line"),
    [
        (
            _held(1, (4500, "$45.00"), (0, "$0.00")),
            "Hay 1 venta en revisión por $45.00 que no cuento mientras alguien la revisa.",
        ),
        (
            _held(3, (123450, "$1,234.50"), (0, "$0.00")),
            "Hay 3 ventas en revisión por $1,234.50 que no cuento mientras alguien las revisa.",
        ),
        (
            _held(3, (123450, "$1,234.50"), (50000, "$500.00")),
            "Hay 3 ventas en revisión ($1,234.50 según la tableta); mientras alguien las revisa, "
            "cuento $500.00, lo que valían antes del cambio.",
        ),
        (
            _held(1, (5600, "$56.00"), (5000, "$50.00")),
            "Hay 1 venta en revisión ($56.00 según la tableta); mientras alguien la revisa, "
            "cuento $50.00, lo que valía antes del cambio.",
        ),
        (
            _held(1, (4000, "$40.00"), (5000, "$50.00")),  # a discount without permission
            "Hay 1 venta en revisión ($40.00 según la tableta); mientras alguien la revisa, "
            "cuento $50.00, lo que valía antes del cambio.",
        ),
    ],
    ids=["one-new", "several-new", "several-partly-counted", "one-edited", "counted-above"],
)
def test_held_line(held: HeldSales, line: str) -> None:
    assert held_line(held) == line


def test_the_figures_are_followed_by_the_held_sales(
    example: Any, el_guero: dict[UUID, str]
) -> None:
    plain = example("get_sales_summary")
    held = _held(1, (5600, "$56.00"), (5000, "$50.00"))
    envelope = plain.model_copy(update={"meta": plain.meta.model_copy(update={"held_sales": held})})
    reply = render(
        "get_sales_summary", {"period": "last_week", "location_id": CENTRO}, envelope, el_guero
    )
    assert reply.text.splitlines()[0] == "La semana pasada en Centro vendiste $184,320.50."
    assert reply.text.splitlines()[-1] == (
        "Hay 1 venta en revisión ($56.00 según la tableta); mientras alguien la revisa, "
        "cuento $50.00, lo que valía antes del cambio."
    )


def test_no_held_sales_add_no_line(example: Any, el_guero: dict[UUID, str]) -> None:
    reply = render(
        "get_sales_summary",
        {"period": "last_week", "location_id": CENTRO},
        example("get_sales_summary"),
        el_guero,
    )
    assert "revisión" not in reply.text
    assert (
        no_data("get_sales_summary", {"period": "yesterday"}).text
        == "No tengo datos de ayer todavía."
    )


def test_an_empty_period_with_held_sales_says_so(el_guero: dict[UUID, str], fake_rpc: Any) -> None:
    fake_rpc.answers["get_sales_summary"] = RpcEnvelope[Any].model_validate(
        {
            "ok": False,
            "error": {"code": "no_data", "message": "No sales loaded for the period"},
            "meta": {
                "as_of": "2026-10-12T09:00:00-06:00",
                "held_sales": {
                    "count": 1,
                    "amount": {"raw": 4500, "text": "$45.00"},
                    "counted": {"raw": 0, "text": "$0.00"},
                },
            },
        }
    )
    request = AgentRequest.model_validate(
        {
            "tenant_id": str(uuid4()),
            "user_id": str(uuid4()),
            "location_ids": [str(i) for i in el_guero],
            "channel": "whatsapp",
            "conversation_id": str(uuid4()),
            "input": {"type": "text", "text": "cuánto vendí ayer"},
        }
    )

    def no_pending(request: AgentRequest, action: PendingAction) -> AgentResponse:
        raise AssertionError("no pending-change tap in this test")

    def no_broker(request: AgentRequest, locations: Any) -> AgentResponse:
        raise AssertionError("a template question never reaches the broker")

    response = answer(
        request, locations=el_guero, rpc=fake_rpc, broker=no_broker, pending=no_pending
    )
    (message,) = response.messages
    assert isinstance(message, TextMsg)
    assert response.route == "template"
    assert message.text == (
        "No tengo datos de ayer todavía.\n"
        "Hay 1 venta en revisión por $45.00 que no cuento mientras alguien la revisa."
    )
