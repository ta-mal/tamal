"""TM-314 round 2: a read RPC whose period has sales only on days being re-counted (after a move of
the location's Tamal start date) answers no_data with the contract's RECOUNTING_RPC_MESSAGE, which
the agent matches on to say the sales are being re-counted, not that there are none. Called as
`authenticated` with the El Güero owner's claims, on the seed, in a transaction rolled back.
Needs MERMIA_DB_URL and the seed (supabase db reset loads it).
"""

import json
from typing import Any

import psycopg
import pytest

from mermia_contracts.rpc import RECOUNTING_RPC_MESSAGE, RPCS, RpcEnvelope

pytestmark = pytest.mark.db

TENANT = "03299e41-28bd-5779-bcc6-0e5e76580fad"
CENTRO = "705e8e51-376b-5785-adbb-405eff4e2a22"
OWNER = {"tenant_id": TENANT, "location_ids": None, "app_role": "owner", "session": "account"}
DAY = {"from": "2026-10-10", "to": "2026-10-10"}


@pytest.mark.parametrize(
    "rpc, sql, args",
    [
        ("get_sales_summary", "api.get_sales_summary(%s::jsonb, %s::uuid)", [DAY, CENTRO]),
        (
            "compare_periods",
            "api.compare_periods('net_sales', %s::jsonb, %s::jsonb, %s::uuid)",
            [DAY, {"from": "2026-10-03", "to": "2026-10-03"}, CENTRO],
        ),
        (
            "compare_locations",
            "api.compare_locations('net_sales', %s::jsonb, array[%s::uuid])",
            [DAY, CENTRO],
        ),
        (
            "get_cancellations",
            "api.get_cancellations(%s::jsonb, 'cancellations', %s::uuid)",
            [DAY, CENTRO],
        ),
    ],
)
def test_a_period_being_re_counted_says_so(
    db_url: str, rpc: str, sql: str, args: list[Any]
) -> None:
    values = [json.dumps(a) if isinstance(a, dict) else a for a in args]
    with psycopg.connect(db_url) as conn:
        conn.execute(
            """insert into public.pos_sales_cutover_pending
                 (tenant_id, location_id, from_date, to_date)
               values (%s, %s, '2026-10-10', '2026-10-10')""",
            (TENANT, CENTRO),
        )
        conn.execute("set local role authenticated")
        conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(OWNER)])
        conn.execute("set local app.today = '2026-10-12'")
        row = conn.execute(f"select {sql}", values).fetchone()
        conn.rollback()
    assert row is not None
    envelope = RpcEnvelope[Any].model_validate(row[0])
    assert rpc in RPCS
    assert envelope.error is not None and envelope.error.code == "no_data"
    assert envelope.error.message == RECOUNTING_RPC_MESSAGE
