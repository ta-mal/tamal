"""TM-159: un-pairing and a push at the same moment, on real connections (pgTAP runs in one
transaction and cannot show it). Contract 03 section 5.8: from the un-pairing on, every call with
the device's token answers `401 device_revoked`.

`app.pos_push_begin` checks `revoked_at` once and the push then writes for seconds. Without a lock
on the device, a push that read the row just before an un-pairing committed would still store its
documents after it. With the device's lock (shared by its pushes, exclusive for an un-pairing):

- an un-pairing that has not committed makes a push that starts wait, and the push is then
  refused (`28000`, the route's `401 device_revoked`);
- a push that already began makes the un-pairing wait until the push commits, so what it stored
  arrived before the device was un-paired;
- a push that starts while an un-pairing waits queues behind it: pushes that overlap cannot keep
  an un-pairing waiting for ever (a stolen tablet pushing over and over);
- an un-pairing a manager may not make is refused before it touches the device's lock.

Each is made to contend for certain (the waiting side is seen waiting on a lock first).
"""

import datetime as dt
import json
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, TENANT, sha256

from mermia_api.pos import push_apply, push_store
from mermia_api.pos.push_apply import apply_push
from mermia_api.v1 import device_admin
from tamal_contracts.sync import PushRequest

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
NOW = dt.datetime(2026, 12, 3, 20, 0, tzinfo=dt.UTC)
FLOOD = 8
"""Connections the tablet pushes on at once: before TM-327, FLOOD * HOLD_S is past the
un-pairing's 5 s."""
HOLD_S = 1.0


@contextmanager
def _paired(db_url: str, location: UUID) -> Iterator[UUID]:
    """A device paired at `location`, removed after the test with its audit rows."""
    made = uuid4()
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            """insert into public.pos_device (id, tenant_id, location_id, name, platform,
                                              app_version, folio_prefix, token_hash, paired_by)
               values (%s, %s, %s, 'Carrera', 'android', '1.0.0', %s, %s, %s)""",
            (made, TENANT, location, made.hex[:6].upper(), sha256(str(made)), OWNER),
        )
    yield made
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute("delete from public.audit_log where entity_id = %s", (made,))
        admin.execute("delete from public.pos_device where id = %s", (made,))


@pytest.fixture
def device(db_url: str) -> Iterator[UUID]:
    with _paired(db_url, CENTRO) as made:
        yield made


@pytest.fixture
def polanco_device(db_url: str) -> Iterator[UUID]:
    with _paired(db_url, POLANCO) as made:
        yield made


def _as(conn: Conn, user: UUID, role: str, locations: list[str] | None) -> None:
    claims = {
        "sub": str(uuid4()),
        "role": "authenticated",
        "tenant_id": str(TENANT),
        "app_user_id": str(user),
        "app_role": role,
        "session": "account",
        "location_ids": locations,
    }
    conn.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps(claims),))
    conn.execute("set local role authenticated")


def _revoke(conn: Conn, device: UUID) -> str:
    _as(conn, OWNER, "owner", None)
    row = conn.execute("select changed from app.revoke_device(%s)", (device,)).fetchone()
    assert row is not None
    return "revoked" if row[0] else "already"


def _push_begin(conn: Conn, device: UUID) -> str:
    conn.execute("set local role service_role")
    try:
        conn.execute(
            "select * from app.pos_push_begin(%s, %s)", (device, sha256(str(device)))
        ).fetchone()
    except psycopg.errors.InvalidAuthorizationSpecification:  # 28000: un-paired
        conn.rollback()
        return "refused"
    except psycopg.errors.LockNotAvailable:  # 55P03: waited past its lock_timeout
        conn.rollback()
        return "busy"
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


def test_a_push_that_starts_while_an_un_pairing_waits_queues_behind_it(
    db_url: str, device: UUID
) -> None:
    """Push one holds the device; the un-pairing waits for it; push two starts meanwhile. Once
    push one commits, the un-pairing must go next, while push two is still open: if push two
    could take the device beside push one, a tablet pushing over and over would hand the device
    on from push to push and the un-pairing would never get it. Push two is then refused."""
    with (
        psycopg.connect(db_url, autocommit=True) as admin,
        psycopg.connect(db_url) as one,
        psycopg.connect(db_url) as two,
        psycopg.connect(db_url) as three,
    ):
        for conn in (two, three):
            conn.execute("set lock_timeout = '20s'")
            conn.commit()
        assert _push_begin(one, device) == "begun"
        revoked: list[str] = []
        late: list[str] = []

        def run_revoke() -> None:
            revoked.append(_revoke(two, device))
            two.commit()

        un_pairing = threading.Thread(target=run_revoke)
        push_two = threading.Thread(target=lambda: late.append(_push_begin(three, device)))
        un_pairing.start()
        try:
            assert _waiting_on_a_lock(admin, two.info.backend_pid), "the un-pairing never waited"
            push_two.start()
            assert _waiting_on_a_lock(admin, three.info.backend_pid), "push two never waited"
            one.commit()
            un_pairing.join(timeout=5)
            went_first = not un_pairing.is_alive()
        finally:
            push_two.join(timeout=30)
            three.rollback()  # push two left open: what kept the un-pairing waiting before
            un_pairing.join(timeout=30)
        assert went_first, "the un-pairing still waited behind push two"
        assert revoked == ["revoked"]
        assert late == ["refused"]


def test_an_un_pairing_out_of_scope_never_waits_on_the_device(
    db_url: str, polanco_device: UUID
) -> None:
    """A manager of Centro asks to un-pair Polanco's device while it pushes. The answer is
    `404` at once: waiting on the device's lock first would tell them it exists and is pushing,
    and make Polanco's pushes wait."""
    with psycopg.connect(db_url) as one, psycopg.connect(db_url) as two:
        assert _push_begin(one, polanco_device) == "begun"
        two.execute("set lock_timeout = '500ms'")
        two.commit()
        _as(two, MANAGER, "manager", [str(CENTRO)])
        try:
            two.execute("select changed from app.revoke_device(%s)", (polanco_device,))
            outcome = "revoked"
        except psycopg.errors.NoDataFound:
            outcome = "not found"
        except psycopg.errors.LockNotAvailable:
            outcome = "waited on the device"
        finally:
            two.rollback()
            one.rollback()
        assert outcome == "not found"


# TM-513: a rename takes the device's row, not its lock ----------------------------------------


def _rename(conn: Conn, device: UUID, name: str, who: UUID = OWNER) -> str:
    _as(conn, who, "owner", None)
    row = conn.execute("select old_name from app.rename_device(%s, %s)", (device, name)).fetchone()
    assert row is not None
    return "renamed"


def test_a_rename_waits_for_a_push_that_already_began_and_then_goes_through(
    db_url: str, device: UUID
) -> None:
    outcomes = _second_waits_for_first(
        db_url, lambda c: _push_begin(c, device), lambda c: _rename(c, device, "Barra")
    )
    assert outcomes == ("begun", "renamed")
    with psycopg.connect(db_url) as admin:
        row = admin.execute("select name from public.pos_device where id = %s", (device,))
        assert row.fetchone() == ("Barra",)


def test_a_push_that_starts_during_a_rename_waits_and_is_not_refused(
    db_url: str, device: UUID
) -> None:
    """A rename un-pairs nothing: the push that waited for it begins."""
    outcomes = _second_waits_for_first(
        db_url, lambda c: _rename(c, device, "Barra"), lambda c: _push_begin(c, device)
    )
    assert outcomes == ("renamed", "begun")


def test_a_rename_out_of_scope_never_waits_on_the_device(db_url: str, polanco_device: UUID) -> None:
    with psycopg.connect(db_url) as one, psycopg.connect(db_url) as two:
        assert _push_begin(one, polanco_device) == "begun"
        two.execute("set lock_timeout = '500ms'")
        two.commit()
        _as(two, MANAGER, "manager", [str(CENTRO)])
        try:
            two.execute("select * from app.rename_device(%s, 'Mía')", (polanco_device,))
            outcome = "renamed"
        except psycopg.errors.NoDataFound:
            outcome = "not found"
        except psycopg.errors.LockNotAvailable:
            outcome = "waited on the device"
        finally:
            two.rollback()
            one.rollback()
        assert outcome == "not found"


# TM-327: one push at a time per tablet ----------------------------------------------------------
# Pushes of one location run one after the other (the sync lock), and each holds its device's
# lock shared from its first statement. Without a cap per tablet, a tablet that keeps many pushes
# begun makes an un-pairing wait for all of them, past its LOCK_TIMEOUT. With it, a second push
# of the same tablet answers busy at once (the route's 503) and the un-pairing waits for one.


def _empty_push(conn: Conn, device: UUID) -> None:
    request = PushRequest(device_id=device, location_id=CENTRO, sent_at=NOW)
    apply_push(conn, device, request, token_hash=sha256(str(device)), received_at=NOW,
               proof_keys=lambda _device, _sealed: {})  # fmt: skip


def test_a_second_push_of_a_tablet_is_busy_at_once_and_another_tablet_still_waits(
    db_url: str, device: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(push_apply, "LOCK_TIMEOUT", "1s")
    with (
        _paired(db_url, CENTRO) as other,
        psycopg.connect(db_url) as one,
        psycopg.connect(db_url) as two,
    ):
        with one.transaction():
            push_store.begin(one, device, sha256(str(device)))  # the first push, running
            started = time.monotonic()
            with pytest.raises(push_store.PushInFlight):
                _empty_push(two, device)
            assert time.monotonic() - started < 0.5, "answered at once, not after a wait"
            with pytest.raises(psycopg.errors.LockNotAvailable):  # waited for the location
                _empty_push(two, other)
        _empty_push(two, device)  # the first one ended: the tablet pushes again


def test_a_tablet_pushing_nonstop_cannot_hold_off_its_un_pairing(
    db_url: str, device: UUID, monkeypatch: pytest.MonkeyPatch
) -> None:
    """FLOOD connections push from the same tablet in a loop, each push holding its locks for
    HOLD_S, so that before TM-327 the pushes begun add up past the un-pairing's limit. The
    un-pairing runs with the route's own limits and must go through."""
    begin = push_store.begin

    def slow_begin(conn: Conn, device_id: UUID, token_hash: str) -> push_store.PushDevice:
        found = begin(conn, device_id, token_hash)
        time.sleep(HOLD_S)  # a heavy push, holding the tablet and the location
        return found

    monkeypatch.setattr(push_store, "begin", slow_begin)
    stop = threading.Event()
    done: list[str] = []
    errors: list[BaseException] = []

    def keep_pushing() -> None:
        with psycopg.connect(db_url) as conn:
            while not stop.is_set():
                try:
                    _empty_push(conn, device)
                    done.append("pushed")
                except push_store.DeviceRevoked:
                    return
                except psycopg.errors.LockNotAvailable:
                    conn.rollback()
                except push_store.PushInFlight:
                    time.sleep(0.01)
                except BaseException as exc:  # noqa: BLE001: reported below
                    errors.append(exc)
                    return

    tablet = [threading.Thread(target=keep_pushing) for _ in range(FLOOD)]
    for thread in tablet:
        thread.start()
    try:
        time.sleep(1.5 * HOLD_S)  # every connection has a push going (or bounced)
        with psycopg.connect(db_url) as manager:
            manager.execute(f"set local lock_timeout = '{device_admin.LOCK_TIMEOUT}'")
            manager.execute(f"set local statement_timeout = '{device_admin.STATEMENT_TIMEOUT}'")
            started = time.monotonic()
            try:
                outcome = _revoke(manager, device)
                manager.commit()
            except psycopg.errors.LockNotAvailable:
                outcome = "503: still waiting for the tablet's pushes"
            waited = time.monotonic() - started
    finally:
        stop.set()
        for thread in tablet:
            thread.join(timeout=60)
    assert not errors, errors
    assert done, "the tablet was pushing"
    assert outcome == "revoked"
    assert waited < 2 * HOLD_S, "it waited for one push at most"
