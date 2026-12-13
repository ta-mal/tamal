"""#275: the agent answers a member only when their role holds every permission its read tools
read with. Cashier, waiter and kitchen get one fixed refusal, whatever they send: no template RPC,
no broker (no LLM), no confirmation handler. The read RPCs refuse them too (TM-277); this gate
keeps their messages from reaching the LLM at all."""

from typing import Any
from uuid import UUID, uuid4

import pytest

from mermia_api.agent import AGENT_PERMISSIONS, NO_ROLE, ROLE_REFUSED, answer, may_use_agent
from mermia_contracts.agent import AgentRequest, AgentResponse, PendingAction, TextMsg
from mermia_contracts.db.models import MemberRole
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role

ANSWERED = (MemberRole.owner, MemberRole.admin, MemberRole.manager, MemberRole.support)
REFUSED = (MemberRole.cashier, MemberRole.waiter, MemberRole.kitchen)

INPUTS = {
    "template question": {"type": "text", "text": "¿cuánto vendí ayer?"},
    "free question": {"type": "text", "text": "¿cuánto me cuesta el kilo de arrachera?"},
    "menu tap": {"type": "action", "action_id": "tpl:food_cost"},
    "approve tap": {"type": "action", "action_id": f"pc:{uuid4()}:approve"},
    "detail tap": {"type": "action", "action_id": f"pc:{uuid4()}:detail"},
    "photo": {"type": "media", "raw_file_id": str(uuid4())},
}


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


class Recorder:
    """Stands in for the broker and the confirmation handler, and records who was reached."""

    def __init__(self) -> None:
        self.broker: list[AgentRequest] = []
        self.pending: list[PendingAction] = []

    def ask_broker(self, request: AgentRequest, locations: Any) -> AgentResponse:
        self.broker.append(request)
        return AgentResponse(messages=[TextMsg(kind="text", text="(broker)")], route="haiku")

    def confirm(self, request: AgentRequest, action: PendingAction) -> AgentResponse:
        self.pending.append(action)
        return AgentResponse(messages=[TextMsg(kind="text", text="(confirm)")], route="handler")


def _ask(
    role: MemberRole | None, input: dict[str, Any], locations: dict[UUID, str], rpc: Any
) -> tuple[AgentResponse, Recorder]:
    seen = Recorder()
    response = answer(
        _request(locations, input),
        role=role,
        locations=locations,
        rpc=rpc,
        broker=seen.ask_broker,
        pending=seen.confirm,
    )
    return response, seen


def _only_text(response: AgentResponse) -> str:
    (message,) = response.messages
    assert isinstance(message, TextMsg)
    return message.text


@pytest.mark.parametrize("role", REFUSED)
@pytest.mark.parametrize("kind", INPUTS)
def test_a_pos_role_gets_the_refusal_and_reaches_nothing(
    role: MemberRole, kind: str, el_guero: dict[UUID, str], fake_rpc: Any
) -> None:
    response, seen = _ask(role, INPUTS[kind], el_guero, fake_rpc)
    assert _only_text(response) == ROLE_REFUSED
    assert response.route == "template"
    assert fake_rpc.calls == []
    assert seen.broker == []
    assert seen.pending == []


@pytest.mark.parametrize("role", ANSWERED)
def test_a_reading_role_gets_its_template_answer(
    role: MemberRole, el_guero: dict[UUID, str], fake_rpc: Any
) -> None:
    response, seen = _ask(role, INPUTS["template question"], el_guero, fake_rpc)
    assert response.route == "template"
    assert _only_text(response).startswith("Ayer en todas tus sucursales vendiste $184,320.50.")
    assert fake_rpc.calls == [("get_sales_summary", {"period": "yesterday"})]
    assert seen.broker == []


@pytest.mark.parametrize("role", ANSWERED)
def test_a_reading_role_reaches_the_broker_and_the_confirmation_handler(
    role: MemberRole, el_guero: dict[UUID, str], fake_rpc: Any
) -> None:
    response, seen = _ask(role, INPUTS["free question"], el_guero, fake_rpc)
    assert _only_text(response) == "(broker)"
    response, seen = _ask(role, INPUTS["approve tap"], el_guero, fake_rpc)
    assert _only_text(response) == "(confirm)"
    assert len(seen.pending) == 1


@pytest.mark.parametrize("kind", INPUTS)
def test_no_role_gets_the_no_role_reply_and_reaches_nothing(
    kind: str, el_guero: dict[UUID, str], fake_rpc: Any
) -> None:
    response, seen = _ask(None, INPUTS[kind], el_guero, fake_rpc)
    assert _only_text(response) == NO_ROLE
    assert fake_rpc.calls == [] and seen.broker == [] and seen.pending == []


def test_the_gate_runs_before_the_location_check(el_guero: dict[UUID, str], fake_rpc: Any) -> None:
    """A refused role learns nothing from a caller bug either: the location mismatch is checked
    only for a role the agent answers."""
    request = _request({next(iter(el_guero)): "Centro"}, INPUTS["template question"])
    seen = Recorder()
    response = answer(
        request,
        role=MemberRole.cashier,
        locations=el_guero,
        rpc=fake_rpc,
        broker=seen.ask_broker,
        pending=seen.confirm,
    )
    assert _only_text(response) == ROLE_REFUSED


def test_the_gate_asks_for_every_permission_the_read_rpcs_read_with() -> None:
    """The four permissions of app.read_forbidden in the read RPCs (TM-277 migration)."""
    expected = {
        Permission.reports_read,
        Permission.costing_read,
        Permission.inventory_read,
        Permission.alerts_read,
    }
    assert expected == AGENT_PERMISSIONS


@pytest.mark.parametrize("role", list(MemberRole))
def test_every_role_is_decided_by_its_permissions(role: MemberRole) -> None:
    """A role the agent answers holds all four; any other role, a new one included, is refused."""
    expected = AGENT_PERMISSIONS.issubset(ROLE_PERMISSIONS[Role(role.value)])
    assert may_use_agent(role) is expected
    assert (role in ANSWERED) is expected
    assert (role in REFUSED) is not expected


def test_an_unknown_role_is_refused() -> None:
    assert may_use_agent(None) is False
    assert may_use_agent("chef") is False  # type: ignore[arg-type]
