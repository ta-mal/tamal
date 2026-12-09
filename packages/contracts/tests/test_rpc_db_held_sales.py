"""#343: the SQL's `meta.held_sales` parses with the contract's Meta, on an ok answer and on a
no_data one. Called as `authenticated` with the El Güero owner's claims, on the seed, in a
transaction rolled back. Needs MERMIA_DB_URL and the seed (supabase db reset loads it).
"""

import json
from typing import Any

import psycopg
import pytest

from mermia_contracts.rpc import RpcEnvelope

pytestmark = pytest.mark.db

TENANT = "03299e41-28bd-5779-bcc6-0e5e76580fad"
CENTRO = "705e8e51-376b-5785-adbb-405eff4e2a22"
OWNER = {"tenant_id": TENANT, "location_ids": None, "app_role": "owner", "session": "account"}


def _hold(conn: psycopg.Connection[Any], day: str, folio: str, total: int) -> None:
    order = conn.execute(
        """insert into public.pos_order (tenant_id, location_id, business_date, folio, channel,
             opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq, total)
           values (%s, %s, %s, %s, 'counter', now(), gen_random_uuid(), gen_random_uuid(),
                   gen_random_uuid(), now(), 1, %s)
           returning id""",
        (TENANT, CENTRO, day, folio, total),
    ).fetchone()
    assert order is not None
    conn.execute(
        """insert into public.pos_sales_gap
             (tenant_id, location_id, order_id, business_date, reason, detail)
           values (%s, %s, %s, %s, 'held: permission_missing', 'test')""",
        (TENANT, CENTRO, order[0], day),
    )


@pytest.mark.parametrize(
    ("day", "ok", "count", "raw"),
    [("2026-10-10", True, 2, 15600), ("2026-10-12", False, 1, 4500)],
    ids=["ok", "no_data"],
)
def test_held_sales_parse_with_the_contract(
    db_url: str, day: str, ok: bool, count: int, raw: int
) -> None:
    with psycopg.connect(db_url) as conn:
        _hold(conn, "2026-10-10", "C-0001", 5600)
        _hold(conn, "2026-10-10", "C-0002", 10000)
        _hold(conn, "2026-10-12", "C-0003", 4500)
        conn.execute("set local role authenticated")
        conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(OWNER)])
        conn.execute("set local app.today = '2026-10-12'")
        row = conn.execute(
            "select api.get_sales_summary(%s::jsonb, %s::uuid)",
            [json.dumps({"from": day, "to": day}), CENTRO],
        ).fetchone()
        conn.rollback()
    assert row is not None
    envelope = RpcEnvelope[Any].model_validate(row[0])
    assert envelope.ok is ok
    held = envelope.meta.held_sales
    assert held is not None and held.count == count and held.amount.raw == raw


@pytest.mark.parametrize(
    "call",
    [
        "api.get_top_dishes(%s::jsonb, 'units', 'desc', 5, %s::uuid)",
        "api.get_sales_breakdown(%s::jsonb, 'category', %s::uuid)",
        "api.get_food_cost_pct(%s::jsonb, %s::uuid)",
        "api.get_menu_engineering(%s::jsonb, %s::uuid)",
    ],
    ids=["top_dishes", "breakdown", "food_cost", "menu_engineering"],
)
def test_held_sales_parse_on_the_other_no_data_answers(db_url: str, call: str) -> None:
    """#423: the four other sales readers' no_data answers carry it too."""
    with psycopg.connect(db_url) as conn:
        _hold(conn, "2026-10-12", "C-0003", 4500)
        conn.execute("set local role authenticated")
        conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(OWNER)])
        conn.execute("set local app.today = '2026-10-12'")
        row = conn.execute(
            f"select {call}",
            [json.dumps({"from": "2026-10-12", "to": "2026-10-12"}), CENTRO],
        ).fetchone()
        conn.rollback()
    assert row is not None
    envelope = RpcEnvelope[Any].model_validate(row[0])
    assert envelope.ok is False
    held = envelope.meta.held_sales
    assert held is not None and held.count == 1 and held.amount.raw == 4500
    assert held.counted.raw == 0
