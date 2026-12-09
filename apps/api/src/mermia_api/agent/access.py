"""Who the agent answers (#275): a member whose role holds every permission its read tools read
with. Today that is owner, admin, manager and support; cashier, waiter and kitchen are refused
before anything runs. The read RPCs refuse those roles as well (TM-277): this gate keeps their
messages from reaching the LLM, the confirmation handler or a template at all."""

from __future__ import annotations

from typing import Final

from mermia_contracts.db.models import MemberRole
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role

AGENT_PERMISSIONS: Final = frozenset(
    {
        # the permissions app.read_forbidden asks for in the read RPCs (TM-277)
        Permission.reports_read,
        Permission.costing_read,
        Permission.inventory_read,
        Permission.alerts_read,
    }
)


def may_use_agent(role: MemberRole | None) -> bool:
    """True when `role` (tenant_member.role, loaded by the server, never taken from the message)
    holds every agent permission. No role, or a role the permission table does not know, is
    refused (fail-closed, like app.has_permission)."""
    if role is None:
        return False
    try:
        known = Role(str(role))
    except ValueError:
        return False
    return AGENT_PERMISSIONS.issubset(ROLE_PERMISSIONS.get(known, frozenset()))
