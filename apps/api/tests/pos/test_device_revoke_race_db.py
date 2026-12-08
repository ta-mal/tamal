"""TM-159: un-pairing and a push at the same moment, on real connections (pgTAP runs in one
transaction and cannot show it). Contract 03 section 5.8: from the un-pairing on, every call with
the device's token answers `401 device_revoked`.

`app.pos_push_begin` checks `revoked_at` once and the push then writes for seconds. Without a lock
on the device's row, a push that read the row just before an un-pairing committed would still
store its documents after it. With `for share` on the row:

- an un-pairing that has not committed makes a push that starts wait, and the push is then
  refused (`28000`, the route's `401 device_revoked`);
- a push that already began makes the un-pairing wait until the push commits, so what it stored
  arrived before the device was un-paired.

Both are made to contend for certain (the waiting side is seen waiting on a lock first).
"""

import json
import threading
import time
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, OWNER, TENANT, sha256

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


@pytest.fixture
def device(db_url: str) -> Iterator[UUID]:
    """A device paired at Centro, removed after the test with its audit rows."""
    made = uuid4()
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            """insert into public.pos_device (id, tenant_id, location_id, name, platform,
                                              app_version, folio_prefix, token_hash, paired_by)
               values (%s, %s, %s, 'Carrera', 'android', '1.0.0', %s, %s, %s)""",
            (made, TENANT, CENTRO, made.hex[:6].upper(), sha256(str(made)), OWNER),
        )
    yield made
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute("delete from public.audit_log where entity_id = %s", (made,))
        admin.execute("delete from public.pos_device where id = %s", (made,))


def _as_owner(conn: Conn) -> None:
    conn.execute(
        "select set_config('request.jwt.claims', %s, true)",
        (
            json.dumps(
                {
                    "sub": str(uuid4()),
                    "role": "authenticated",
                    "tenant_id": str(TENANT),
                    "app_user_id": str(OWNER),
                    "app_role": "owner",
                    "session": "account",
                    "location_ids": None,
                }
            ),
        ),
    )
    conn.execute("set local role authenticated")


def _revoke(conn: Conn, device: UUID) -> str:
    _as_owner(conn)
    row = conn.execute("select changed from app.revoke_device(%s)", (device,)).fetchone()
    assert row is not None
    return "revoked" if row[0] else "already"


def _push_begin(conn: Conn, device: UUID) -> str:
    conn.execute("set local role service_role")
    try:
        conn.execute("select * from app.pos_push_begin(%s)", (device,)).fetchone()
    except psycopg.errors.InvalidAuthorizationSpecification:  # 28000: un-paired
        conn.rollback()
        return "refused"
    return "begun"


def _waiting_on_a_lock(admin: Conn, pid: int) -> bool:
    """Polls until the backend `pid` waits on a lock (10 s at most)."""
    for _ in range(200):
        row = admin.execute(
            "select wait_event_type from pg_stat_activity where pid = %s", (pid,)
        ).fetchone()
        if row is not None and row[0] == "Lock":
            return True
        time.sleep(0.05)
    return False


def _second_waits_for_first(
    db_url: str, first: Callable[[Conn], str], second: Callable[[Conn], str]
) -> tuple[str, str]:
    """`first` runs and keeps its transaction open until `second`, on another connection, is
    seen waiting on a lock; then `first` commits and `second` finishes."""
    with (
        psycopg.connect(db_url, autocommit=True) as admin,
        psycopg.connect(db_url) as one,
        psycopg.connect(db_url) as two,
    ):
        two.execute("set lock_timeout = '20s'")
        two.commit()
        first_outcome = first(one)
        outcome: list[str] = []

        def run_second() -> None:
            outcome.append(second(two))
            two.commit()

        thread = threading.Thread(target=run_second)
        thread.start()
        try:
            waited = _waiting_on_a_lock(admin, two.info.backend_pid)
        finally:
            one.commit()
            thread.join(timeout=30)
        assert not thread.is_alive()
        assert waited, "the second call never waited for the first"
    return first_outcome, outcome[0]


def test_a_push_that_starts_during_an_un_pairing_is_refused(db_url: str, device: UUID) -> None:
    outcomes = _second_waits_for_first(
        db_url, lambda c: _revoke(c, device), lambda c: _push_begin(c, device)
    )
    assert outcomes == ("revoked", "refused")


def test_an_un_pairing_waits_for_a_push_that_already_began(db_url: str, device: UUID) -> None:
    outcomes = _second_waits_for_first(
        db_url, lambda c: _push_begin(c, device), lambda c: _revoke(c, device)
    )
    assert outcomes == ("begun", "revoked")
