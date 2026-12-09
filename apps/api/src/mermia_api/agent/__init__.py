"""The agent (09 section 4.2): a deterministic router and zero-token templates first, the LLM
broker for everything else. Spec: docs/superpowers/specs/2026-11-04-mr-26-router-templates-design.md
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from typing import Any
from uuid import UUID

from mermia_api.agent.access import AGENT_PERMISSIONS, may_use_agent, member_role
from mermia_api.agent.broker import Broker
from mermia_api.agent.router import Match, menu, route
from mermia_api.agent.templates import no_data, recounting, render
from mermia_contracts.agent import (
    AgentRequest,
    AgentResponse,
    AgentRoute,
    PendingAction,
    TextMsg,
    parse_pending_action,
)
from mermia_contracts.db.models import MemberRole
from mermia_contracts.rpc import (
    NO_ROLE_RPC_MESSAGE,
    RECOUNTING_RPC_MESSAGE,
    RPCS,
    RpcEnvelope,
    RpcErrorCode,
)

logger = logging.getLogger(__name__)

RpcCall = Callable[[str, dict[str, Any]], RpcEnvelope[Any]]
PendingHandler = Callable[[AgentRequest, PendingAction], AgentResponse]
"""Answers a tap on a pending change's button (pc:<id>:<verb>): the confirmation service."""

UNAVAILABLE = "No pude consultar eso ahora, inténtalo en un momento."
FORBIDDEN = (
    "Tu puesto no tiene acceso a esa información. Si la necesitas, pídesela al dueño o al gerente."
)
NO_ROLE = (
    "No pude confirmar tu puesto en el restaurante. Pide al dueño que revise tu acceso en Tamal."
)
ROLE_REFUSED = (
    "Tu puesto no tiene acceso a la información del restaurante por WhatsApp. "
    "Si necesitas un dato, pídeselo al dueño o al gerente."
)

__all__ = [
    "AGENT_PERMISSIONS",
    "NO_ROLE",
    "ROLE_REFUSED",
    "answer",
    "may_use_agent",
    "member_role",
]


def answer(
    request: AgentRequest,
    *,
    role: MemberRole | None,
    locations: Mapping[UUID, str],
    rpc: RpcCall,
    broker: Broker,
    pending: PendingHandler,
) -> AgentResponse:
    """Answers one message. `role` is `member_role(conn, request.tenant_id, request.user_id)`
    (public.membership.role) and `locations` names exactly the request's locations; the channel
    layer loads both from the database, never from the message. A role the agent does not answer
    (#275) gets one fixed refusal before anything else runs: no template RPC, no broker, no
    confirmation handler. A location mismatch is a caller bug and must not be answered with a
    wrong scope."""
    # TODO: #234 the WhatsApp channel passes role=member_role(...) for the request's tenant, user.
    if not may_use_agent(role):
        text = NO_ROLE if role is None or role not in set(MemberRole) else ROLE_REFUSED
        return _reply(TextMsg(kind="text", text=text), "template")
    if set(locations) != set(request.location_ids):
        raise ValueError("locations must name exactly the request's location_ids")
    match = None
    if request.input.type == "text":
        match = route(request.input.text, locations)
    elif request.input.type == "action":
        action = parse_pending_action(request.input.action_id)
        if action is not None:  # a Confirmar tap never reaches the LLM
            return pending(request, action)
        if request.input.action_id in menu(locations):
            _, match = menu(locations)[request.input.action_id]
    if match is None:
        return broker(request, locations)
    return _template(match, locations, rpc)


def _template(match: Match, locations: Mapping[UUID, str], rpc: RpcCall) -> AgentResponse:
    # A token without app_role (or a role without the read permission) gets forbidden from the read
    # RPCs (TM-277), never an empty answer: it gets its own refusal message, not no_data or the
    # try-again fallback.
    try:
        RPCS[match.rpc].args.model_validate(match.args)
        envelope = rpc(match.rpc, match.args)
        if envelope.ok:
            return _reply(render(match.rpc, match.args, envelope, locations), "template")
        if envelope.error is not None and envelope.error.code == RpcErrorCode.no_data:
            # A period being re-counted (TM-314) gets the re-count reply alone, on purpose: until
            # the re-count ends there are no figures to set its held sales (#343) against.
            if envelope.error.message == RECOUNTING_RPC_MESSAGE:
                return _reply(recounting(match.rpc, match.args), "template")
            return _reply(no_data(match.rpc, match.args, envelope.meta.held_sales), "template")
        if envelope.error is not None and envelope.error.code == RpcErrorCode.forbidden:
            no_role = envelope.error.message == NO_ROLE_RPC_MESSAGE
            return _reply(TextMsg(kind="text", text=NO_ROLE if no_role else FORBIDDEN), "template")
        logger.error("rpc %s failed: %s", match.rpc, envelope.error)
    except Exception:
        # an RPC, transport or shape failure: the broker would call the same RPCs
        logger.exception("rpc %s failed", match.rpc)
    return _reply(TextMsg(kind="text", text=UNAVAILABLE), "fallback")


def _reply(message: TextMsg, route: AgentRoute) -> AgentResponse:
    return AgentResponse(messages=[message], route=route)
