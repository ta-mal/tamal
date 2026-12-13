"""TM-288: apply_pending_change retries a deadlock (40P01) when it owns the transaction.

A price or recipe write locks the sync counter of every location of the tenant at commit
(TM-161), so the deadlock shows at the commit. The forced test makes a real one with two
connections: the writer (A) applies a price and waits at commit for a counter that B holds,
then B asks for the pending_change row A locked. A's deadlock_timeout is the shorter, so
Postgres aborts A. Needs MERMIA_DB_URL and the seed; it commits for real and cleans up.
"""

import os
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.types.json import Jsonb
from pydantic import TypeAdapter

from mermia_api.confirm import apply as apply_module
from mermia_api.confirm.apply import APPLY_MAX_ATTEMPTS, apply_pending_change
from mermia_contracts.db.models import PendingChangeStatus
from mermia_contracts.pending import (
    TARGET_TYPE,
    ApplyCode,
    ApplyPendingChangeArgs,
    ApplyResult,
    ChangeProposal,
    PendingKind,
)

pytestmark = pytest.mark.db

TENANT = UUID("03299e41-28bd-5779-bcc6-0e5e76580fad")
CENTRO = UUID("705e8e51-376b-5785-adbb-405eff4e2a22")
OWNER = UUID("eb52f6ad-4d75-5b06-9881-9f68f4fb05a0")
# Agua de horchata: no other test targets it (the change rows stay: the audit log is append-only)
HORCHATA = UUID("13523ead-5ebf-552d-b723-0701a893c6e4")
FUTURE = "2099-01-01"  # no dish-cost snapshot is recomputed
PROPOSAL: TypeAdapter[Any] = TypeAdapter(ChangeProposal)


@pytest.fixture
def url() -> str:
    value = os.environ.get("MERMIA_DB_URL")
    if not value:
        pytest.skip("MERMIA_DB_URL is not set")
    return value


@pytest.fixture
def sleeps(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """Record the pauses between attempts and skip them."""
    seen: list[float] = []
    monkeypatch.setattr(apply_module, "_sleep", seen.append)
    return seen


@pytest.fixture
def price_change(url: str) -> Iterator[UUID]:
    """A pending menu price at FUTURE, committed; removed (but for the append-only audit) after."""
    payload = PROPOSAL.dump_python(
        PROPOSAL.validate_python(
            {
                "kind": PendingKind.menu_item_price_set,
                "target_id": HORCHATA,
                "values": {
                    "price_gross": 9100,
                    "location_id": str(CENTRO),
                    "effective_from": FUTURE,
                },
            }
        ),
        mode="json",
    )
    with psycopg.connect(url) as c:
        c.execute(
            "insert into public.sync_counter (tenant_id, location_id) "
            "select tenant_id, id from public.location where tenant_id = %s "
            "on conflict (tenant_id, location_id) do nothing",
            (TENANT,),
        )
        row = c.execute(
            """insert into public.pending_change
                 (tenant_id, kind, target_type, target_id, base_version, payload,
                  proposed_by_user, proposed_via, expires_at)
               values (%s, %s, %s, %s, app.pending_base_version(%s, %s, %s), %s, %s, 'agent',
                       now() + interval '1 day')
               returning id""",
            (
                TENANT,
                PendingKind.menu_item_price_set.value,
                TARGET_TYPE[PendingKind.menu_item_price_set],
                HORCHATA,
                PendingKind.menu_item_price_set.value,
                HORCHATA,
                Jsonb(payload),
                Jsonb(payload),
                OWNER,
            ),
        ).fetchone()
    assert row is not None
    change = UUID(str(row[0]))
    try:
        yield change
    finally:
        with psycopg.connect(url) as c:
            c.execute(
                "delete from public.menu_item_price where menu_item_id = %s "
                "and location_id = %s and effective_from = %s",
                (HORCHATA, CENTRO, FUTURE),
            )


def scalar(url: str, sql: str, *args: Any) -> Any:
    with psycopg.connect(url) as c:
        row = c.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


def apply_with_a_real_deadlock(url: str, change: UUID) -> ApplyResult:
    """A applies `change` on a connection that owns its transaction; B makes A the victim once."""
    # deadlock_timeout is superuser-only: the local stack's supabase_admin sets it
    admin_url = url.replace("//postgres:", "//supabase_admin:", 1)
    try:
        # 2 s of slack: B must ask for the row lock before A's one deadlock check fires
        a = psycopg.connect(admin_url, options="-c deadlock_timeout=2s")
    except psycopg.OperationalError:
        if os.environ.get("CI"):
            raise  # in CI the real-deadlock proof must run, never skip silently
        pytest.skip("needs a superuser connection (supabase_admin) to set deadlock_timeout")
    b = psycopg.connect(admin_url, options="-c deadlock_timeout=30s")
    monitor = psycopg.connect(admin_url, autocommit=True)
    try:
        a_pid = a.info.backend_pid
        # B takes the first location's counter (A's commit locks them all, in id order)
        b.execute(
            "select 1 from public.sync_counter where tenant_id = %s "
            "order by location_id limit 1 for update",
            (TENANT,),
        )
        with ThreadPoolExecutor(2) as pool:
            applied = pool.submit(
                apply_pending_change, a, ApplyPendingChangeArgs(id=change, user_id=OWNER)
            )

            def b_wants_the_change() -> None:
                # A waits at commit once the apply has written: B then asks for A's row lock
                deadline = time.monotonic() + 20
                while True:
                    row = monitor.execute(
                        "select 1 from pg_stat_activity where pid = %s "
                        "and wait_event_type = 'Lock'",
                        (a_pid,),
                    ).fetchone()
                    if row:
                        break
                    if time.monotonic() > deadline:
                        raise AssertionError("A never waited for the counter lock")
                    time.sleep(0.02)
                b.execute(
                    "update public.pending_change set expires_at = expires_at where id = %s",
                    (change,),
                )
                # A was aborted and rolled back, so this wait ended; B lets the counters go
                b.commit()

            freed = pool.submit(b_wants_the_change)
            freed.result(timeout=30)
            return applied.result(timeout=30)
    finally:
        a.close()
        b.close()
        monitor.close()


def test_a_deadlock_at_commit_is_retried_and_the_change_applies(
    url: str, price_change: UUID, sleeps: list[float]
) -> None:
    result = apply_with_a_real_deadlock(url, price_change)

    assert (result.code, result.status) == (ApplyCode.applied, PendingChangeStatus.applied)
    assert len(sleeps) >= 1  # the first attempt was the victim


def test_a_retried_apply_writes_once(url: str, price_change: UUID, sleeps: list[float]) -> None:
    result = apply_with_a_real_deadlock(url, price_change)

    assert result.code is ApplyCode.applied
    assert (
        scalar(
            url,
            "select count(*) from public.menu_item_price where menu_item_id = %s "
            "and location_id = %s and effective_from = %s and price_gross = 9100",
            HORCHATA,
            CENTRO,
            FUTURE,
        )
        == 1
    )
    assert (
        scalar(
            url,
            "select count(*) from public.audit_log where pending_change_id = %s "
            "and action = 'pending_change.apply'",
            price_change,
        )
        == 1
    )
    # a tap after the retry is the no-op the database gives any second tap
    with psycopg.connect(url) as c:
        again = apply_pending_change(c, ApplyPendingChangeArgs(id=price_change, user_id=OWNER))
    assert again.code is ApplyCode.already_applied


@contextmanager
def fault_on_price_insert(url: str, errcode: str) -> Iterator[str]:
    """A trigger on menu_item_price that raises `errcode` only in a session that sets the
    returned setting name to 'on'. Unique names and a guard keep other tests and parallel runs
    unaffected; the schema (and the trigger with it) is dropped in a finally."""
    tag = uuid4().hex[:12]
    schema, setting = f"tm288_{tag}", f"tm288.fail_{tag}"
    with psycopg.connect(url, autocommit=True) as ddl:
        try:
            ddl.execute(
                f"""create schema {schema};
                   create function {schema}.fault() returns trigger language plpgsql as $$
                   begin
                     if current_setting('{setting}', true) = 'on' then
                       raise exception 'fault' using errcode = '{errcode}';
                     end if;
                     return null;
                   end $$;
                   create trigger zz_{schema} after insert on public.menu_item_price
                     for each row execute function {schema}.fault()"""
            )
            yield setting
        finally:
            ddl.execute(f"drop trigger if exists zz_{schema} on public.menu_item_price")
            ddl.execute(f"drop schema if exists {schema} cascade")


def test_a_deadlock_that_keeps_coming_stops_after_a_few_tries(
    url: str, price_change: UUID, sleeps: list[float]
) -> None:
    with (
        fault_on_price_insert(url, "40P01") as setting,
        psycopg.connect(url, autocommit=True) as c,
    ):
        c.execute("select set_config(%s, 'on', false)", (setting,))
        with pytest.raises(psycopg.errors.DeadlockDetected):
            apply_pending_change(c, ApplyPendingChangeArgs(id=price_change, user_id=OWNER))
        assert len(sleeps) == APPLY_MAX_ATTEMPTS - 1
        assert all(s >= 0 for s in sleeps)
    status = scalar(
        url, "select status::text from public.pending_change where id = %s", price_change
    )
    assert status == "pending"


def test_no_retry_inside_a_transaction_the_caller_holds(
    url: str, price_change: UUID, sleeps: list[float]
) -> None:
    with (
        fault_on_price_insert(url, "40P01") as setting,
        psycopg.connect(url) as c,  # the first statement opens the caller's transaction
    ):
        c.execute("select set_config(%s, 'on', false)", (setting,))
        with pytest.raises(psycopg.errors.DeadlockDetected):
            apply_pending_change(c, ApplyPendingChangeArgs(id=price_change, user_id=OWNER))
    assert sleeps == []


def test_other_errors_are_not_retried(url: str, price_change: UUID, sleeps: list[float]) -> None:
    with (
        fault_on_price_insert(url, "55000") as setting,
        psycopg.connect(url, autocommit=True) as c,
    ):
        c.execute("select set_config(%s, 'on', false)", (setting,))
        result = apply_pending_change(c, ApplyPendingChangeArgs(id=price_change, user_id=OWNER))
    assert result.code is ApplyCode.failed  # a business outcome, returned once
    assert sleeps == []
