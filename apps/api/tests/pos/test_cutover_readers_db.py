"""TM-314 round 2: while a move of a location's Tamal start date is re-counted, the sales readers
leave the days still pending out and say so (`missing_days`, coverage under 100 %), so a part-way
day never reads as a full one. The readers run as a person on the agent's path (authenticated, no
service role); once the re-count is done the days count again.
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig
from sales_rig import OWNER, SALES_TODAY, on, paid_order, summary

from mermia_api.pos import cutover_drain, reproject_chunk, sales_approvals
from mermia_api.pos.reproject_job import Chunk
from mermia_contracts.rpc import RECOUNTING_RPC_MESSAGE

pytestmark = pytest.mark.db

DAYS = [SALES_TODAY - dt.timedelta(days=n) for n in (12, 11, 10)]
PER_DAY = 4
RECOUNTING = {"code": "no_data", "message": RECOUNTING_RPC_MESSAGE}


def _missing(n: int, of: int) -> list[dict[str, str]]:
    return [{"code": "missing_days", "message": f"Faltan datos de {n} de {of} días del periodo."}]


def _days(answer: dict[str, Any]) -> list[dict[str, str]]:
    """The answer's missing_days flags (POS tickets carry no guests: `partial_data` is always
    there, and is not what this file tests)."""
    return [f for f in answer["flags"] if f["code"] == "missing_days"]


@pytest.fixture(autouse=True)
def no_date(conn: psycopg.Connection[Any], rig: Rig) -> None:
    conn.execute(f"set app.today = '{SALES_TODAY.isoformat()}'")
    conn.commit()
    rig.prove = True


@pytest.fixture
def watcher(db_url: str) -> Iterator[psycopg.Connection[Any]]:
    """A second connection that sees only what is committed."""
    with psycopg.connect(db_url) as c:
        yield c


def _pos_tickets(conn: psycopg.Connection[Any], rig: Rig, day: dt.date) -> int:
    row = conn.execute(
        """select count(*) from public.sale_ticket t
           join public.source s on s.id = t.source_id and s.kind = 'mermia_pos'
           where t.tenant_id = %s and t.location_id = %s and t.business_date = %s""",
        (rig.tenant, rig.here, day),
    ).fetchone()
    conn.rollback()
    assert row is not None
    return int(row[0])


def test_a_day_being_re_counted_is_missing_and_the_covered_days_stay_exact(
    rig: Rig, watcher: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    tablet, cashier = rig.device(), rig.person("cashier")
    orders = [paid_order(rig, tablet, cashier, on(d), 2800) for d in DAYS for _ in range(PER_DAY)]
    rig.push(tablet, orders=orders)
    # The start date on the second day: the last two days count, the first one is not POS's yet.
    first = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, DAYS[1], user_id=OWNER)
    assert first.code == "set" and first.reprojection is not None and not first.reprojection.cut
    before = summary(watcher, rig, DAYS[0], DAYS[2])
    assert _days(before) == _missing(1, 3)  # the first day has no sales at all yet
    covered_net = before["data"]["net_sales"]["raw"]
    assert before["data"]["tickets"] == 2 * PER_DAY

    seen: list[tuple[int, dict[str, Any], dict[str, Any]]] = []
    try_lock = reproject_chunk.try_cutover_lock

    def snapshot(conn: Any, tenant: UUID, location: UUID) -> bool:
        seen.append(
            (
                _pos_tickets(watcher, rig, DAYS[0]),
                summary(watcher, rig, DAYS[0], DAYS[2]),
                summary(watcher, rig, DAYS[0], DAYS[0]),
            )
        )
        return try_lock(conn, tenant, location)

    monkeypatch.setattr(cutover_drain, "try_cutover_lock", snapshot)

    # The start date one day earlier: the first day is re-counted, three orders a chunk.
    moved = sales_approvals.set_cutover(
        rig.conn, rig.tenant, rig.here, DAYS[0], user_id=OWNER, chunk=Chunk(orders=3)
    )

    assert moved.code == "set"
    assert any(0 < n < PER_DAY for n, _, _ in seen), "no snapshot caught the day part way"
    for n, week, day in seen:
        assert week["ok"], week
        assert week["data"]["net_sales"]["raw"] == covered_net, (n, week)
        assert week["data"]["tickets"] == 2 * PER_DAY, (n, week)
        assert _days(week) == _missing(1, 3), (n, week)
        assert week["meta"]["coverage_pct"] < 100
        assert not day["ok"] and day["error"] == RECOUNTING, (n, day)

    after = summary(watcher, rig, DAYS[0], DAYS[2])
    assert _days(after) == [] and after["meta"]["coverage_pct"] == 100
    assert after["data"]["tickets"] == 3 * PER_DAY
    alone = summary(watcher, rig, DAYS[0], DAYS[0])
    assert alone["ok"] and alone["data"]["tickets"] == PER_DAY and _days(alone) == []
    assert after["data"]["net_sales"]["raw"] == covered_net + alone["data"]["net_sales"]["raw"]
