"""Who the agent answers (#275): a member whose role holds every permission its read tools read
with. Today that is owner, admin, manager and support; cashier, waiter and kitchen are refused
before anything runs. The read RPCs refuse those roles as well (TM-277): this gate keeps their
messages from reaching the LLM, the confirmation handler or a template at all. The role is the
user's public.membership.role, read by member_role() on the server."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from mermia_contracts.db.models import MemberRole
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role

if TYPE_CHECKING:
    import psycopg

AGENT_PERMISSIONS: Final = frozenset(
    {
        # the permissions app.read_forbidden asks for in the read RPCs (TM-277)
        Permission.reports_read,
        Permission.costing_read,
        Permission.inventory_read,
        Permission.alerts_read,
    }
)


def member_role(conn: psycopg.Connection[Any], tenant_id: UUID, user_id: UUID) -> MemberRole | None:
    """The role `answer()` needs: the user's public.membership.role in the tenant, read on the
    server's own connection for the request's tenant_id and user_id. None when the user has no
    membership there, or a role this code does not know (both refused)."""
    row = conn.execute(
        "select role::text from public.membership where tenant_id = %s and user_id = %s",
        [tenant_id, user_id],
    ).fetchone()
    if row is None:
        return None
    try:
        return MemberRole(row[0])
    except ValueError:
        return None


def may_use_agent(role: MemberRole | None) -> bool:
    """True when `role` (public.membership.role, from member_role(), never taken from the
    message) holds every agent permission. No role, or a role the permission table does not know, is
    refused (fail-closed, like app.has_permission)."""
    if role is None:
        return False
    try:
        known = Role(str(role))
    except ValueError:
        return False
    return AGENT_PERMISSIONS.issubset(ROLE_PERMISSIONS.get(known, frozenset()))
