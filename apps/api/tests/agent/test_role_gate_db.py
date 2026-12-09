"""#275: the agent's role gate agrees with the database. A role the agent answers gets an answer
from the read RPCs; a role it refuses is refused by them too (TM-277), so the gate never hides
something the role could read, and a permission change on either side fails here.

Each RPC is called as `authenticated` with the El Güero claims and one role. Needs MERMIA_DB_URL
and the seed (supabase db reset loads it).
"""

import json
import os
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest

from mermia_api.agent import may_use_agent, member_role
from mermia_contracts.db.models import MemberRole

pytestmark = pytest.mark.db

TENANT = "03299e41-28bd-5779-bcc6-0e5e76580fad"
OWNER_USER = "eb52f6ad-4d75-5b06-9881-9f68f4fb05a0"  # the seed's members
MANAGER_USER = "240e45f0-ef48-5654-a835-8fbc70de15bc"

# one RPC per set of permissions the read RPCs ask for (see 20261203200000_read_rpcs_require_role)
CALLS = {
    "get_sales_summary": "select api.get_sales_summary(period => '\"last_week\"'::jsonb)",
    "get_food_cost_pct": "select api.get_food_cost_pct(period => '\"last_week\"'::jsonb)",
    "get_cost_alerts": "select api.get_cost_alerts(since => '\"last_30d\"'::jsonb)",
    "get_data_status": "select api.get_data_status()",
}


@pytest.fixture
def db_url() -> str:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    return url


def _call(db_url: str, sql: str, role: MemberRole) -> Any:
    claims = {
        "tenant_id": TENANT,
        "location_ids": None,
        "app_role": role.value,
        "session": "account",
    }
    with psycopg.connect(db_url) as conn:
        # the dish costs the cost RPCs read (as in test_rpc_db_forbidden.py); rolled back below
        conn.execute("select app.compute_dish_costs(%s, '2026-09-01', '2026-10-12')", [TENANT])
        conn.execute("set local role authenticated")
        conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
        conn.execute("set local app.today = '2026-10-12'")
        row = conn.execute(sql).fetchone()
        conn.rollback()
    assert row is not None
    return row[0]


@pytest.mark.parametrize(
    ("tenant", "user", "role"),
    [
        (TENANT, OWNER_USER, MemberRole.owner),
        (TENANT, MANAGER_USER, MemberRole.manager),
        (TENANT, str(uuid4()), None),  # no membership
        (str(uuid4()), OWNER_USER, None),  # another tenant
    ],
)
def test_member_role_reads_the_membership(
    db_url: str, tenant: str, user: str, role: MemberRole | None
) -> None:
    with psycopg.connect(db_url) as conn:
        assert member_role(conn, UUID(tenant), UUID(user)) == role


def test_member_role_reads_a_pos_role(db_url: str) -> None:
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "update public.membership set role = 'waiter', can_approve = '{}' where user_id = %s",
            [MANAGER_USER],
        )
        role = member_role(conn, UUID(TENANT), UUID(MANAGER_USER))
        conn.rollback()
    assert role == MemberRole.waiter
    assert not may_use_agent(role)


@pytest.mark.parametrize("rpc", sorted(CALLS))
@pytest.mark.parametrize("role", list(MemberRole))
def test_the_gate_refuses_exactly_the_roles_the_rpcs_refuse(
    db_url: str, role: MemberRole, rpc: str
) -> None:
    envelope = _call(db_url, CALLS[rpc], role)
    if may_use_agent(role):
        assert envelope["ok"], envelope
    else:
        assert not envelope["ok"] and envelope["error"]["code"] == "forbidden", envelope
