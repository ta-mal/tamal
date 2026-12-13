"""#531 item 2 (#507): the `for update` on the business day's price row in `app.menu_set_place`,
proven with two real connections (the MR-63 way, `costing/test_recipe_structure_concurrency.py`).

pgTAP runs in one transaction and cannot show a wait. Here, at 01:30 on 2026-12-10 (business day
12-09, calendar day 12-10), A holds the business day's row (39000) and changes it to 38000 without
committing; B, an owner's overnight edit, must wait for A, then read 38000 as the price it
replaces. Without the lock B reads 39000 (what was committed when it looked), writes over A's
change and the audit says "39000 to 42000" for a price that was 38000. There is no sleep-based
race: the test waits until B is visibly blocked (`pg_locks`, B's own pid), then commits A.

Commits a throwaway item with two price rows in the seed's Centro and removes them at the end.
"""

import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, TENANT

pytestmark = [pytest.mark.db]

NOW = "2026-12-10 07:30:00+00"
LOCK_TIMEOUT = "-c lock_timeout=60s"  # a stuck lock fails the test instead of hanging it
BLOCKED_POLLS = 600
BLOCKED_STEP_S = 0.1
RESULT_TIMEOUT_S = 90

Conn = psycopg.Connection[Any]


@pytest.fixture
def item(db_url: str) -> Iterator[tuple[UUID, UUID]]:
    """A dish of the seed's tenant with two committed price rows: (item id, business day's row)."""
    item_id, day_row = uuid4(), uuid4()
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        category = admin.execute(
            "select id from public.menu_category where tenant_id = %s and is_active"
            " and location_id is null order by id limit 1",
            (TENANT,),
        ).fetchone()
        assert category is not None
        admin.execute(
            "insert into public.menu_item (id, tenant_id, location_id, name, category_id, kind)"
            " values (%s, %s, %s, 'Prueba candado', %s, 'dish')",
            (item_id, TENANT, CENTRO, category[0]),
        )
        admin.execute(
            "insert into public.menu_item_price (id, tenant_id, location_id, menu_item_id,"
            " price_gross, effective_from, effective_to) values"
            " (%s, %s, %s, %s, 39000, '2026-01-01', '2026-12-09'),"
            " (%s, %s, %s, %s, 40000, '2026-12-10', null)",
            (day_row, TENANT, CENTRO, item_id, uuid4(), TENANT, CENTRO, item_id),
        )
    try:
        yield item_id, day_row
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where menu_item_id = %s", (item_id,))
            admin.execute(
                "delete from public.menu_item_location where menu_item_id = %s", (item_id,)
            )
            admin.execute("delete from public.menu_item where id = %s", (item_id,))


def _waiting(url: str, pid: int) -> bool:
    with psycopg.connect(url) as watcher:
        row = watcher.execute(
            "select count(*) from pg_locks where pid = %s and not granted", (pid,)
        ).fetchone()
    assert row is not None
    return bool(row[0] > 0)


def test_an_overnight_edit_waits_for_the_business_day_row_and_reads_its_new_price(
    db_url: str, item: tuple[UUID, UUID]
) -> None:
    item_id, day_row = item
    a = psycopg.connect(db_url, options=LOCK_TIMEOUT)
    b = psycopg.connect(db_url, options=LOCK_TIMEOUT)
    try:
        for conn in (a, b):
            conn.execute("select set_config('app.now', %s, false)", (NOW,))
            conn.commit()  # a rollback would undo the setting
        precondition = b.execute(
            "select app.menu_business_day(%s, %s) <> app.menu_calendar_day(%s, %s)",
            (TENANT, CENTRO, TENANT, CENTRO),
        ).fetchone()
        b.rollback()
        assert precondition == (True,), "the rig's clock must be overnight"
        a.execute(
            "update public.menu_item_price set price_gross = 38000 where id = %s", (day_row,)
        )  # A holds the row, uncommitted

        def edit() -> Any:
            row = b.execute(
                "select was, now_is from app.menu_set_place(%s, %s, %s, '{\"price\": 42000}')",
                (TENANT, item_id, CENTRO),
            ).fetchone()
            b.commit()
            return row

        with ThreadPoolExecutor(1) as pool:
            outcome = pool.submit(edit)
            for _ in range(BLOCKED_POLLS):
                if _waiting(db_url, b.info.backend_pid):
                    break
                if outcome.done():
                    pytest.fail(f"B finished without waiting for A's row lock: {outcome}")
                time.sleep(BLOCKED_STEP_S)
            else:
                pytest.fail("B never waited for A's row lock")
            a.commit()
            row = outcome.result(timeout=RESULT_TIMEOUT_S)
    finally:
        a.rollback()
        a.close()
        b.close()
    assert row is not None
    was, now_is = row
    assert was["price"] == 38000, was  # what A committed, not the 39000 B first saw
    assert now_is["price"] == 42000, now_is
