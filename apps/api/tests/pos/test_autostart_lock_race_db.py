"""#312 under `autostart`: a location's first pairing writes its start date under the cut-over
lock, as a date change does.

`sales_rules.start_on_pairing` runs in the pairing's transaction and writes the location's
`pos_sales_cutover` row when it has none. It must take the same locks as
`app.pos_sales_set_cutover`, in the same order: the location's cut-over lock
(`app.pos_sales_lock_cutover`, TM-316), then its sync counter. With the sync counter alone it
did not exclude an SR batch becoming applied (the SR guard takes only the cut-over lock since
TM-316): the batch of the pairing day and the pairing's start date on that day both committed,
and the day counted twice. Real connections show it; pgTAP runs in one transaction and cannot.
"""

import datetime as dt
import secrets
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import OWNER, POLANCO, TENANT

from mermia_api.pos import sales_rules
from mermia_api.pos.sales_rules import NoDate

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]

PAIRED = dt.datetime(2027, 3, 1, 18, tzinfo=dt.UTC)  # noon in Mexico: after the seed's SR days
CHOSEN = dt.date(2027, 4, 1)
SET_DATE = "select app.pos_sales_set_cutover(%s, %s, %s, %s, 2000)"
POLLS, STEP_S, RESULT_TIMEOUT_S = 100, 0.1, 60


@dataclass
class FirstPairing:
    """Polanco (no device, no POS order in the seed) with its first tablet, rule `autostart`."""

    db_url: str
    device: UUID
    batches: list[UUID] = field(default_factory=list)


@pytest.fixture
def first(db_url: str, monkeypatch: pytest.MonkeyPatch) -> Iterator[FirstPairing]:
    monkeypatch.setattr(sales_rules, "NO_DATE", NoDate.autostart)
    device = uuid4()
    with psycopg.connect(db_url) as admin:
        admin.execute(
            """insert into public.pos_device (id, tenant_id, location_id, name, platform,
                                              app_version, folio_prefix, token_hash, paired_by,
                                              paired_at, created_at)
               values (%s, %s, %s, 'Caja prueba', 'android', '1.0.0', %s, %s, %s, %s, %s)""",
            (device, TENANT, POLANCO, secrets.token_hex(3).upper(), secrets.token_hex(32),
             OWNER, PAIRED, PAIRED),
        )  # fmt: skip
    rig = FirstPairing(db_url, device)
    try:
        yield rig
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.import_batch where id = any(%s)", (rig.batches,))
            admin.execute(
                "delete from public.pos_sales_cutover where tenant_id = %s and location_id = %s",
                (TENANT, POLANCO),
            )
            admin.execute(
                """delete from public.audit_log where tenant_id = %s and entity_id = %s
                     and action like 'pos_sales.%%'""",
                (TENANT, POLANCO),
            )
            admin.execute("delete from public.pos_device where id = %s", (device,))


def _connect(db_url: str, role: str = "postgres") -> Conn:
    conn = psycopg.connect(db_url, options="-c lock_timeout=20s")
    conn.execute(f"set role {role}")
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
    return conn


def _apply_sr_batch(conn: Conn, rig: FirstPairing, day: dt.date) -> None:
    """An SR sales batch of `day` at Polanco becomes applied (the SR guard runs), committed."""
    sr = conn.execute(
        """select source_id, parser, split_part(slice_key, ':', 1) || ':'
                  || split_part(slice_key, ':', 2) from public.import_batch
           where tenant_id = %s and location_id = %s and status = 'applied'
             and parser <> 'tamal_pos@v1'
             and slice_key ~ ':\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2}$'
           order by id limit 1""",
        (TENANT, POLANCO),
    ).fetchone()
    assert sr is not None, "the seed has an applied SR sales batch at Polanco"
    try:
        row = conn.execute(
            """insert into public.import_batch
                 (tenant_id, source_id, location_id, parser, slice_key, status, applied_at)
               values (%s, %s, %s, %s, %s, 'applied', now()) returning id""",
            (TENANT, sr[0], POLANCO, sr[1], f"{sr[2]}:{day}:{day}"),
        ).fetchone()
        assert row is not None
        rig.batches.append(row[0])
        conn.commit()
    except BaseException:
        conn.rollback()
        raise


def _wait_done_or_blocked(db_url: str, pid: int, outcome: Future[Any]) -> None:
    with psycopg.connect(db_url, autocommit=True) as watcher:
        for _ in range(POLLS):
            if outcome.done():
                return
            row = watcher.execute(
                "select count(*) from pg_locks where pid = %s and not granted", (pid,)
            ).fetchone()
            if row is not None and row[0]:
                return
            time.sleep(STEP_S)
    pytest.fail("the other transaction neither finished nor waited")


def _start_date(db_url: str) -> tuple[dt.date, UUID | None] | None:
    with psycopg.connect(db_url) as c:
        row = c.execute(
            """select cutover_date, set_by from public.pos_sales_cutover
               where tenant_id = %s and location_id = %s""",
            (TENANT, POLANCO),
        ).fetchone()
    return None if row is None else (row[0], row[1])


def _sr_days_from(db_url: str, day: dt.date) -> int:
    """Applied SR sales batches at Polanco that cover `day` or later."""
    with psycopg.connect(db_url) as c:
        row = c.execute(
            """select count(*) from public.import_batch
               where tenant_id = %s and location_id = %s and status = 'applied'
                 and parser <> 'tamal_pos@v1'
                 and slice_key ~ ':\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2}$'
                 and split_part(slice_key, ':', 4)::date >= %s""",
            (TENANT, POLANCO, day),
        ).fetchone()
    assert row is not None
    return int(row[0])


def test_an_sr_batch_of_the_first_pairing_day_waits_for_the_pairing_then_is_refused(
    first: FirstPairing, db_url: str
) -> None:
    with (
        _connect(db_url, "service_role") as pair,
        _connect(db_url) as imp,
        ThreadPoolExecutor(1) as pool,
    ):
        day = sales_rules.start_on_pairing(pair, TENANT, POLANCO)
        assert day == PAIRED.date()
        outcome = pool.submit(_apply_sr_batch, imp, first, day)
        _wait_done_or_blocked(db_url, imp.info.backend_pid, outcome)
        pair.commit()
        refused: BaseException | None = None
        try:
            outcome.result(timeout=RESULT_TIMEOUT_S)
        except psycopg.errors.ObjectNotInPrerequisiteState as error:  # 55000: the SR guard
            refused = error
    start = _start_date(db_url)
    assert start == (day, None)
    assert _sr_days_from(db_url, day) == 0, "SR and Tamal both count the first pairing day"
    assert refused is not None


@pytest.mark.parametrize("before", ["pairing", "date change"])
def test_a_date_change_racing_the_first_pairing_ends_with_the_persons_date(
    first: FirstPairing, db_url: str, before: str
) -> None:
    with (
        _connect(db_url, "service_role") as pair,
        _connect(db_url, "service_role") as person,
        ThreadPoolExecutor(1) as pool,
    ):
        if before == "pairing":
            day = sales_rules.start_on_pairing(pair, TENANT, POLANCO)
            assert day == PAIRED.date()
            moved = pool.submit(
                lambda: person.execute(SET_DATE, (TENANT, POLANCO, CHOSEN, OWNER)).fetchone()
            )
            _wait_done_or_blocked(db_url, person.info.backend_pid, moved)
            pair.commit()
            answer = moved.result(timeout=RESULT_TIMEOUT_S)
            person.commit()
            assert answer is not None
            assert (answer[0]["code"], answer[0]["before"]) == ("set", day.isoformat())
        else:
            answer = person.execute(SET_DATE, (TENANT, POLANCO, CHOSEN, OWNER)).fetchone()
            assert answer is not None and answer[0]["code"] == "set"
            started = pool.submit(sales_rules.start_on_pairing, pair, TENANT, POLANCO)
            _wait_done_or_blocked(db_url, pair.info.backend_pid, started)
            person.commit()
            assert started.result(timeout=RESULT_TIMEOUT_S) is None  # a person's date stays
            pair.commit()
    assert _start_date(db_url) == (CHOSEN, OWNER)


def test_the_first_pairing_waits_for_the_re_project_holding_the_cutover_lock(
    first: FirstPairing, db_url: str
) -> None:
    with _connect(db_url, "service_role") as job, _connect(db_url, "service_role") as pair:
        taken = job.execute(
            "select app.pos_sales_try_cutover_lock(%s, %s)", (TENANT, POLANCO)
        ).fetchone()
        assert taken == (True,)
        pair.execute("set lock_timeout = '1s'")
        with pytest.raises(psycopg.errors.LockNotAvailable):
            sales_rules.start_on_pairing(pair, TENANT, POLANCO)
        pair.rollback()
        job.rollback()
    assert _start_date(db_url) is None
