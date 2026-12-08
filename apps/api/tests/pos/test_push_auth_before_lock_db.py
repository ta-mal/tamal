"""TM-330: a push checks who sends it, and derives its proof keys, before it takes any lock.

A push takes, in order, its tablet's one-push key (TM-327), the tablet's pairing lock (shared,
the un-pairing's is exclusive) and its location's sync lock (`app.pos_push_begin`). Before
TM-330 the token and the un-pairing were checked only inside `app.pos_push_begin`, after the
first two locks, and the proof keys were derived under all three, inside the 8 s cap. Now:

- a token that is not the tablet's, or a tablet that was un-paired, is refused before any lock,
  so it neither bounces off a push in flight (`503`) nor waits behind an un-pairing;
- the proof keys are derived before the locks, from the sealed PIN keys read then; if a PIN
  changed while the push waited for its location, they are derived again from what the push
  reads under the lock, so a proof is never checked against a PIN key the location no longer has.

Each case holds the locks from another connection first, so a push that took one would wait or
bounce, and the test would see it.
"""

import threading
import time
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig, at, proof_keys
from route_rig import Clock, auth, client, give_token, push_body

from mermia_api.pos import push_store
from mermia_api.pos.push_apply import apply_push
from mermia_api.pos.push_store import PushDevice
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
FAST_S = 2.0
"""Well under the push's 10 s lock limit: an answer this quick took no lock that was held."""
WRONG = "0" * 64


@contextmanager
def locks_held(db_url: str, rig: Rig, device: UUID) -> Iterator[Conn]:
    """Another connection holds every lock a push of `device` takes, until the block ends."""
    with psycopg.connect(db_url) as holder:
        holder.execute("set role service_role")
        holder.execute(
            "select pg_advisory_xact_lock(hashtextextended('tamal/push-device/' || %s, 0))",
            (str(device),),
        )
        holder.execute(
            "select pg_advisory_xact_lock(hashtextextended('tamal/pair-device/' || %s, 0))",
            (str(device),),
        )
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.location_of(device)))
        yield holder
        holder.rollback()


def _request(rig: Rig, device: UUID, **docs: Any) -> PushRequest:
    return PushRequest.model_validate(push_body(device, rig.location_of(device), **docs))


def _push(rig: Rig, conn: Conn, device: UUID, token_hash: str) -> None:
    """A push that must be refused, and fast."""
    started = time.monotonic()
    try:
        apply_push(
            conn,
            device,
            _request(rig, device),
            token_hash=token_hash,
            received_at=at(0),
            proof_keys=proof_keys,
        )
    finally:
        assert time.monotonic() - started < FAST_S, "the push waited for a lock"


def test_a_wrong_token_is_refused_before_the_push_takes_any_lock(rig: Rig, db_url: str) -> None:
    """Before: the one-push key came first, so a wrong token on a tablet that was pushing
    answered `503` (try again) instead of `401`."""
    device = rig.device()
    with (
        locks_held(db_url, rig, device),
        psycopg.connect(db_url) as conn,
        pytest.raises(push_store.UnknownDevice),
    ):
        _push(rig, conn, device, WRONG)


def test_an_un_paired_tablet_is_refused_before_the_push_takes_any_lock(
    rig: Rig, db_url: str
) -> None:
    device = rig.device()
    rig.conn.execute("set local role postgres")
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (device,))
    rig.conn.commit()
    with (
        locks_held(db_url, rig, device),
        psycopg.connect(db_url) as conn,
        pytest.raises(push_store.DeviceRevoked),
    ):
        _push(rig, conn, device, rig.token_hashes[device])


def test_a_bad_token_on_the_route_is_401_while_the_locks_are_held(rig: Rig, db_url: str) -> None:
    device = rig.device()
    give_token(rig, device)
    with locks_held(db_url, rig, device), client(db_url, Clock()) as api:
        started = time.monotonic()
        answer = api.post(
            "/v1/pos/sync/push",
            json=push_body(device, rig.location_of(device)),
            headers=auth("tamal_device_" + "A" * 43),
        )
        assert time.monotonic() - started < FAST_S
    assert answer.status_code == 401, answer.text
    assert answer.json()["error"]["code"] == "unauthenticated"


def _locks_of(conn: Conn) -> int:
    """Advisory and row locks this connection's transaction holds."""
    row = conn.execute(
        """select count(*) from pg_locks
           where pid = pg_backend_pid() and locktype not in ('relation', 'virtualxid')"""
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_the_proof_keys_are_derived_before_the_push_takes_its_locks(rig: Rig, db_url: str) -> None:
    device = rig.device()
    waiter = rig.person("waiter")
    held: list[int] = []
    with psycopg.connect(db_url) as conn:

        def watched(found: PushDevice, sealed: Mapping[UUID, bytes]) -> dict[UUID, bytes]:
            held.append(_locks_of(conn))
            return proof_keys(found, sealed)

        answer = apply_push(
            conn,
            device,
            _request(rig, device, sessions=[rig.session(device, waiter, at(-1))]),
            token_hash=rig.token_hashes[device],
            received_at=at(0),
            proof_keys=watched,
        )
    assert held == [0], "derived once, with no lock held"
    (result,) = answer.results
    assert result.outcome is PushOutcome.applied, result
    assert SyncFlag.identity_unverified not in result.flags, "the proof was checked and passed"


def test_a_pin_changed_while_the_push_waited_is_derived_again_under_the_lock(
    rig: Rig, db_url: str
) -> None:
    """The push reads the sealed PIN keys, derives, then waits for its tablet (an un-pairing
    holds it here). Meanwhile the waiter's PIN changes. Under the lock the push reads the new
    sealed key and derives again: the proof made with the old PIN no longer passes."""
    device = rig.device()
    waiter = rig.person("waiter")
    proof = rig.session(device, waiter, at(-1))  # made with the PIN the waiter has now
    seen: list[Mapping[UUID, bytes]] = []

    def watched(found: PushDevice, sealed: Mapping[UUID, bytes]) -> dict[UUID, bytes]:
        seen.append(dict(sealed))
        return proof_keys(found, sealed)

    answers: list[PushResponse | BaseException] = []
    with psycopg.connect(db_url) as holder, psycopg.connect(db_url) as conn:
        holder.execute(
            "select pg_advisory_xact_lock(hashtextextended('tamal/pair-device/' || %s, 0))",
            (str(device),),
        )

        def run() -> None:
            try:
                answers.append(
                    apply_push(
                        conn,
                        device,
                        _request(rig, device, sessions=[proof]),
                        token_hash=rig.token_hashes[device],
                        received_at=at(0),
                        proof_keys=watched,
                    )
                )
            except BaseException as exc:  # reported below
                answers.append(exc)

        pushing = threading.Thread(target=run)
        pushing.start()
        for _ in range(100):
            if seen:
                break
            time.sleep(0.05)
        assert seen, "the push derived its keys before it waited"
        rig.conn.execute("set local role postgres")
        rig.conn.execute(
            "update public.staff set pin_key_sealed = %s where id = %s",
            (b"\x01" + b"\x07" * 32, waiter),
        )
        rig.conn.commit()
        holder.rollback()  # the tablet's lock is free: the push goes on
        pushing.join(timeout=30)
    (answer,) = answers
    assert isinstance(answer, PushResponse), answer
    assert len(seen) == 2 and seen[0] != seen[1], "derived again from the new sealed key"
    (result,) = answer.results
    assert SyncFlag.identity_unverified in result.flags, "checked against the PIN it has now"
