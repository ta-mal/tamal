"""TM-277: a read RPC refuses a token without app_role with the contract's forbidden error.

RLS hides every row from such a token, so an empty answer would read as "no hay ventas cargadas"
or an empty alert list. Each of the 11 RPCs is called as `authenticated` with the El Güero
owner's claims minus app_role, and the answer must parse as the C3 envelope with error code
forbidden. Needs MERMIA_DB_URL and the seed (supabase db reset loads it).
"""

import json
from typing import Any

import psycopg
import pytest
from pydantic import TypeAdapter

from mermia_contracts.rpc import NO_ROLE_RPC_MESSAGE, RPCS, RpcEnvelope, RpcErrorCode

pytestmark = pytest.mark.db

TENANT = "03299e41-28bd-5779-bcc6-0e5e76580fad"
CENTRO = "705e8e51-376b-5785-adbb-405eff4e2a22"
NO_ROLE = {"tenant_id": TENANT, "location_ids": None}
CASHIER = {**NO_ROLE, "app_role": "cashier", "session": "account"}
OWNER = {**NO_ROLE, "app_role": "owner", "session": "account"}

# one call per RPC, with arguments the owner gets an answer for (as the agent's executor sends them)
ARGS: dict[str, dict[str, Any]] = {
    "get_sales_summary": {"period": "last_week", "location_id": CENTRO},
    "compare_periods": {"metric": "net_sales", "period_a": "last_week", "period_b": "prev_week"},
    "compare_locations": {"metric": "net_sales", "period": "last_week"},
    "get_top_dishes": {"period": "this_month", "metric": "units"},
    "get_sales_breakdown": {"period": "last_week", "by": "category"},
    "get_cancellations": {"period": "last_week"},
    "get_dish_margin": {"dish": "tacos al pastor", "location_id": CENTRO},
    "get_food_cost_pct": {"period": "last_week"},
    "get_menu_engineering": {"period": "last_30d"},
    "get_cost_alerts": {"since": "last_30d"},
    "get_data_status": {},
}

JSONB_ARGS = {"period", "since", "period_a", "period_b"}


def call(db_url: str, rpc: str, args: dict[str, Any], claims: dict[str, Any]) -> Any:
    def cast(name: str) -> str:
        return "jsonb" if name in JSONB_ARGS else "uuid" if name == "location_id" else "text"

    params = ", ".join(f'"{name}" => %s::{cast(name)}' for name in args)
    values = [json.dumps(v) if cast(k) == "jsonb" else v for k, v in args.items()]
    with psycopg.connect(db_url) as conn:
        conn.execute("select app.compute_dish_costs(%s, '2026-09-01', '2026-10-12')", [TENANT])
        conn.execute("set local role authenticated")
        conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
        conn.execute("set local app.today = '2026-10-12'")
        row = conn.execute(f"select api.{rpc}({params})", values).fetchone()
        conn.rollback()
    assert row is not None
    return row[0]


def test_every_rpc_is_covered() -> None:
    assert set(ARGS) == set(RPCS)


@pytest.mark.parametrize("rpc", sorted(RPCS))
def test_a_token_without_app_role_is_forbidden(db_url: str, rpc: str) -> None:
    RPCS[rpc].args.model_validate(ARGS[rpc])
    adapter: TypeAdapter[Any] = TypeAdapter(RpcEnvelope[RPCS[rpc].data])  # type: ignore[misc,arg-type]
    owner = adapter.validate_python(call(db_url, rpc, ARGS[rpc], OWNER))
    assert owner.ok, owner.error
    refused = adapter.validate_python(call(db_url, rpc, ARGS[rpc], NO_ROLE))
    assert not refused.ok and refused.error is not None
    assert refused.error.code == RpcErrorCode.forbidden
    assert refused.error.message == NO_ROLE_RPC_MESSAGE


@pytest.mark.parametrize("rpc", ["get_sales_summary", "get_food_cost_pct", "get_cost_alerts"])
def test_a_role_without_the_permission_is_forbidden(db_url: str, rpc: str) -> None:
    adapter: TypeAdapter[Any] = TypeAdapter(RpcEnvelope[RPCS[rpc].data])  # type: ignore[misc,arg-type]
    refused = adapter.validate_python(call(db_url, rpc, ARGS[rpc], CASHIER))
    assert not refused.ok and refused.error is not None
    assert refused.error.code == RpcErrorCode.forbidden
    assert refused.error.message.startswith("role cashier may not read this (needs ")
