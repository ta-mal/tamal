"""MR-26: answer() sends what the router takes to a template and everything else to the broker
(spec: Pipeline, RPC failures)."""

import logging
import subprocess
import sys
from functools import partial
from typing import Any
from uuid import UUID, uuid4

import pytest

from mermia_api import agent
from mermia_api.agent.broker import StubBroker
from mermia_contracts.agent import (
    AgentRequest,
    AgentResponse,
    ChoicesMsg,
    PendingAction,
    TextMsg,
)
from mermia_contracts.db.models import MemberRole
from mermia_contracts.rpc import NO_ROLE_RPC_MESSAGE, RECOUNTING_RPC_MESSAGE, RpcEnvelope

answer = partial(agent.answer, role=MemberRole.owner)  # the role gate: test_role_gate.py
UNAVAILABLE = "No pude consultar eso ahora, inténtalo en un momento."


def _request(locations: dict[UUID, str], input: dict[str, Any]) -> AgentRequest:
    return AgentRequest.model_validate(
        {
            "tenant_id": str(uuid4()),
            "user_id": str(uuid4()),
            "location_ids": [str(i) for i in locations],
            "channel": "whatsapp",
            "conversation_id": str(uuid4()),
            "input": input,
        }
    )


def _no_pending(request: AgentRequest, action: PendingAction) -> AgentResponse:
    raise AssertionError("no pending-change tap in this test")


def _text(locations: dict[UUID, str], text: str) -> AgentRequest:
    return _request(locations, {"type": "text", "text": text})


def _reply_text(response: AgentResponse) -> str:
    (message,) = response.messages
    assert isinstance(message, TextMsg)
    return message.text


def _error(code: str, message: str = "x") -> RpcEnvelope[Any]:
    return RpcEnvelope[Any].model_validate(
        {
            "ok": False,
            "error": {"code": code, "message": message},
            "meta": {"as_of": "2026-10-12T09:00:00-06:00"},
        }
    )


def test_a_matched_question_is_answered_by_a_template(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    response = answer(
        _text(el_guero, "¿cuánto vendí ayer?"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response).startswith("Ayer en todas tus sucursales vendiste $184,320.50.")
    assert fake_rpc.calls == [("get_sales_summary", {"period": "yesterday"})]
    assert counting_broker.calls == []


@pytest.mark.parametrize(
    "input",
    [
        {"type": "text", "text": "¿qué vino me recomiendas?"},
        {"type": "action", "action_id": "row:3"},
        {"type": "media", "raw_file_id": str(uuid4())},
    ],
)
def test_everything_else_goes_to_the_broker_unchanged(
    input: dict[str, Any], el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    request = _request(el_guero, input)
    response = answer(
        request, locations=el_guero, rpc=fake_rpc, broker=counting_broker, pending=_no_pending
    )
    assert response.route == "haiku"  # what the counting broker answers
    assert counting_broker.calls == [(request, el_guero)]
    assert fake_rpc.calls == []


def test_locations_must_be_the_requests_locations(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    request = _text({next(iter(el_guero)): "Centro"}, "¿cuánto vendí ayer?")
    with pytest.raises(ValueError, match="location_ids"):
        answer(
            request, locations=el_guero, rpc=fake_rpc, broker=counting_broker, pending=_no_pending
        )


def test_no_data_gets_a_template_reply(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    fake_rpc.answers["get_sales_summary"] = _error("no_data")
    response = answer(
        _text(el_guero, "cuánto vendí ayer"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == "No tengo datos de ayer todavía."


@pytest.mark.parametrize(
    "rpc, text, reply",
    [
        (
            "get_sales_summary",
            "cuánto vendí ayer",
            "Estoy recalculando las ventas de ayer por el cambio de fecha de inicio de Tamal. "
            "Pregúntame de nuevo más tarde.",
        ),
        (
            "compare_periods",
            "ventas de la semana pasada vs la anterior",
            "Estoy recalculando las ventas de esas semanas por el cambio de fecha de inicio de "
            "Tamal. Pregúntame de nuevo más tarde.",
        ),
    ],
)
def test_days_being_re_counted_are_not_called_no_data(
    el_guero: dict[UUID, str],
    fake_rpc: Any,
    counting_broker: Any,
    rpc: str,
    text: str,
    reply: str,
) -> None:
    # TM-314: the sales exist but are left out while a start date move re-counts them
    fake_rpc.answers[rpc] = _error("no_data", RECOUNTING_RPC_MESSAGE)
    response = answer(
        _text(el_guero, text),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == reply


@pytest.mark.parametrize(
    "failure",
    [_error("internal"), RuntimeError("connection reset")],
    ids=["internal", "raised"],
)
def test_other_failures_get_the_fixed_fallback_reply(
    failure: Any,
    el_guero: dict[UUID, str],
    fake_rpc: Any,
    counting_broker: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake_rpc.answers["get_sales_summary"] = failure
    with caplog.at_level(logging.ERROR, logger="mermia_api.agent"):
        response = answer(
            _text(el_guero, "cuánto vendí ayer"),
            locations=el_guero,
            rpc=fake_rpc,
            broker=counting_broker,
            pending=_no_pending,
        )
    assert response.route == "fallback"
    assert _reply_text(response) == UNAVAILABLE
    assert counting_broker.calls == []
    assert "get_sales_summary" in caplog.text


def test_forbidden_gets_its_own_reply_not_the_try_again_one(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    fake_rpc.answers["get_sales_summary"] = _error("forbidden")
    response = answer(
        _text(el_guero, "cuánto vendí ayer"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == (
        "Tu puesto no tiene acceso a esa información. "
        "Si la necesitas, pídesela al dueño o al gerente."
    )
    assert counting_broker.calls == []


def test_forbidden_for_a_sign_in_without_a_role_does_not_send_them_to_the_owner(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    fake_rpc.answers["get_sales_summary"] = _error("forbidden", NO_ROLE_RPC_MESSAGE)
    response = answer(
        _text(el_guero, "cuánto vendí ayer"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == (
        "No pude confirmar tu puesto en el restaurante. "
        "Pide al dueño que revise tu acceso en Tamal."
    )
    assert counting_broker.calls == []


def test_data_that_does_not_fit_gets_the_fallback_reply(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any, example: Any
) -> None:
    envelope = example("get_sales_summary").model_copy(update={"data": {"net_sales": "lots"}})
    fake_rpc.answers["get_sales_summary"] = envelope
    response = answer(
        _text(el_guero, "cuánto vendí ayer"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "fallback"
    assert _reply_text(response) == UNAVAILABLE


MENU = {
    "tpl:sales_yesterday": ("get_sales_summary", {"period": "yesterday"}),
    "tpl:sales_period": ("get_sales_summary", {"period": "last_week"}),
    "tpl:compare_periods": (
        "compare_periods",
        {"metric": "net_sales", "period_a": "last_week", "period_b": "prev_week"},
    ),
    "tpl:top_dishes": (
        "get_top_dishes",
        {"period": "this_month", "metric": "units", "order": "desc", "limit": 5},
    ),
    "tpl:food_cost": ("get_food_cost_pct", {"period": "yesterday"}),
    "tpl:compare_locations": ("compare_locations", {"metric": "net_sales", "period": "last_week"}),
    "tpl:payment_methods": ("get_sales_breakdown", {"period": "yesterday", "by": "payment_method"}),
    "tpl:data_status": ("get_data_status", {}),
}


def test_the_stub_broker_offers_the_template_menu(el_guero: dict[UUID, str]) -> None:
    response = StubBroker()(_text(el_guero, "¿qué vino me recomiendas?"), el_guero)
    assert response.route == "fallback"
    (message,) = response.messages
    assert isinstance(message, ChoicesMsg)
    assert message.text == "Todavía no sé responder eso. Prueba con una de estas:"
    assert [o.id for o in message.options] == list(MENU)
    assert all(len(o.label) <= 24 for o in message.options)


def test_a_one_location_user_is_not_offered_the_location_ranking() -> None:
    centro = {UUID("705e8e51-376b-5785-adbb-405eff4e2a22"): "Centro"}
    response = StubBroker()(_text(centro, "¿qué vino me recomiendas?"), centro)
    (message,) = response.messages
    assert isinstance(message, ChoicesMsg)
    assert "tpl:compare_locations" not in [o.id for o in message.options]


@pytest.mark.parametrize(("action_id", "call"), MENU.items())
def test_each_menu_tap_runs_its_template(
    action_id: str,
    call: tuple[str, dict[str, Any]],
    el_guero: dict[UUID, str],
    fake_rpc: Any,
    counting_broker: Any,
) -> None:
    request = _request(el_guero, {"type": "action", "action_id": action_id})
    response = answer(
        request, locations=el_guero, rpc=fake_rpc, broker=counting_broker, pending=_no_pending
    )
    assert response.route == "template"
    assert fake_rpc.calls == [call]
    assert counting_broker.calls == []


def test_an_unknown_menu_tap_goes_to_the_broker(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    request = _request(el_guero, {"type": "action", "action_id": "tpl:foo"})
    answer(request, locations=el_guero, rpc=fake_rpc, broker=counting_broker, pending=_no_pending)
    assert len(counting_broker.calls) == 1
    assert fake_rpc.calls == []


def test_a_location_ranking_tap_from_a_one_location_user_goes_to_the_broker(
    fake_rpc: Any, counting_broker: Any
) -> None:
    centro = {UUID("705e8e51-376b-5785-adbb-405eff4e2a22"): "Centro"}
    request = _request(centro, {"type": "action", "action_id": "tpl:compare_locations"})
    answer(request, locations=centro, rpc=fake_rpc, broker=counting_broker, pending=_no_pending)
    assert len(counting_broker.calls) == 1
    assert fake_rpc.calls == []


def test_the_template_path_loads_no_llm_sdk() -> None:
    # Agno is installed in the workspace; MR-27 will import it inside mermia_api.agent
    code = (
        "import sys, mermia_api.agent\n"
        "sdks = {'agno', 'openai', 'anthropic', 'google'}\n"
        "loaded = sorted(m for m in sys.modules if m.split('.')[0] in sdks)\n"
        "assert not loaded, loaded\n"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


def test_no_data_on_a_comparison_names_the_weeks(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    fake_rpc.answers["compare_periods"] = _error("no_data")
    response = answer(
        _text(el_guero, "ventas de la semana pasada vs la anterior"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == "No tengo datos completos para comparar esas semanas."


def test_no_data_without_a_period(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    fake_rpc.answers["get_data_status"] = _error("no_data")
    response = answer(
        _text(el_guero, "¿ya están al día mis datos?"),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == "Todavía no tengo datos."


@pytest.mark.parametrize(
    ("text", "reply"),
    [
        (
            "¿cuál es el platillo que más ganancia en pesos me deja este mes?",
            "Todavía no tengo costos de tus platillos para calcular la ganancia de este mes.",
        ),
        ("los 5 platillos más vendidos este mes", "No tengo datos de este mes todavía."),
    ],
)
def test_no_data_on_a_margin_ranking_means_no_costs(
    text: str, reply: str, el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    # real SQL: no_data "No costed dish sales for the period" when no dish has a cost yet
    fake_rpc.answers["get_top_dishes"] = _error("no_data")
    response = answer(
        _text(el_guero, text),
        locations=el_guero,
        rpc=fake_rpc,
        broker=counting_broker,
        pending=_no_pending,
    )
    assert response.route == "template"
    assert _reply_text(response) == reply


def test_a_confirm_tap_goes_to_the_confirmation_handler_never_the_broker(
    el_guero: dict[UUID, str], fake_rpc: Any, counting_broker: Any
) -> None:
    change = uuid4()
    taps: list[PendingAction] = []

    def pending(request: AgentRequest, action: PendingAction) -> AgentResponse:
        taps.append(action)
        return AgentResponse(messages=[TextMsg(kind="text", text="Listo.")], route="handler")

    request = _request(el_guero, {"type": "action", "action_id": f"pc:{change}:approve"})
    response = answer(
        request, locations=el_guero, rpc=fake_rpc, broker=counting_broker, pending=pending
    )
    assert response.route == "handler"
    assert taps == [PendingAction(change_id=change, verb="approve")]
    assert counting_broker.calls == []
