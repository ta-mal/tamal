"""#594: a flood of pairing requests (`POST /v1/devices/pairing-codes/lookup`, `.../pair`) spread
over many addresses stays under each address's wait for wrong codes (`pairing_wait`, checked in
the database), yet must not take every POS connection: pairing shares a few of them, and tablets
the process knows get the rest.

No database: pairing goes through the real `pos_connection` and its connection slots
(`TAMAL_POS_DB_CONNECTIONS`, 10 here) with a stand-in for `psycopg.connect` that waits until the
test lets it go, as a slow transaction under a flood would hold its connection, then answers
"no such code". A tablet's push uses a stand-in connection that takes one of the same slots.
"""

import datetime as dt
import secrets
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.pos import push_apply, sales_rules
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import pairing_slots, pos_device, pos_limits, pos_strangers
from mermia_api.v1.errors import unauthenticated
from mermia_api.v1.pos_device import (
    TOKEN_PREFIX,
    PosDevice,
    new_pairing_token,
    pos_connection,
    pos_secrets,
)
from tamal_contracts.sync import PushResponse

CAP = 10
NOW = dt.datetime(2026, 12, 11, 14, 0, tzinfo=dt.UTC)
WAIT_S = 20.0  # only a bound for a broken run: the threads get there in milliseconds
LOOKUP = "/v1/devices/pairing-codes/lookup"
PAIR = "/v1/devices/pair"


def _paired() -> dict[str, Any]:
    return {
        "outcome": "paired",
        "tenant_id": uuid4(),
        "tenant_name": "Demo",
        "location_id": uuid4(),
        "location_name": "Centro",
        "verifier_key_salt": b"salt",
        "verifier_key_version": 1,
        "device_name": "Caja 1",
        "folio_prefix": "A",
        "paired_at": NOW,
        "paired_by": uuid4(),
        "pairing_code_id": uuid4(),
    }


class _Cursor:
    def __init__(self, conn: "_Conn") -> None:
        self.connection = conn

    def __enter__(self) -> "_Cursor":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def execute(self, *_: object) -> "_Cursor":
        if self.connection.fail is not None:
            raise self.connection.fail
        return self

    def fetchone(self) -> dict[str, Any]:
        if self.connection.outcome == "paired":
            return _paired()
        return {"outcome": self.connection.outcome, "retry_after": 0}


class _Conn:
    """What `pos_connection` and the pairing transaction use of a connection."""

    def __init__(self, outcome: str, fail: Exception | None) -> None:
        self.outcome = outcome
        self.fail = fail

    def __enter__(self) -> "_Conn":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def execute(self, *_: object) -> "_Conn":
        return self

    def commit(self) -> None:
        return None

    @contextmanager
    def transaction(self) -> Iterator[None]:
        yield

    def cursor(self, **_: object) -> _Cursor:
        return _Cursor(self)


class Rig:
    def __init__(self) -> None:
        self.rows: dict[str, PosDevice] = {}
        self.gate = threading.Event()
        self.lock = threading.Lock()
        self.inside = 0  # requests holding a connection until the gate opens
        self.opened = 0  # connections opened, by anyone
        self.outcome = "invalid"  # what the pairing functions answer
        self.fail: Exception | None = None  # or what the transaction raises

    def pair(self) -> str:
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        self.rows[token] = PosDevice(uuid4(), uuid4(), uuid4(), b"salt", 1)
        return token

    def _held(self) -> None:
        with self.lock:
            self.inside += 1
        self.gate.wait(WAIT_S)

    def connect(self, *_: object, **__: object) -> _Conn:
        """Stands in for `psycopg.connect` inside `pos_connection`'s slot."""
        with self.lock:
            self.opened += 1
        self._held()
        return _Conn(self.outcome, self.fail)

    def find(self, _conn: object, token: str) -> PosDevice:
        if token in self.rows:
            return self.rows[token]
        self._held()  # an unknown token's slow lookup holds its connection
        raise unauthenticated()

    def connection(self) -> Iterator[object]:
        """A tablet's connection: one of the same slots, never held."""
        with pos_device.connection_slot():
            with self.lock:
                self.opened += 1
            yield object()


@pytest.fixture
def rig(monkeypatch: pytest.MonkeyPatch) -> Iterator[Rig]:
    r = Rig()
    monkeypatch.setenv("TAMAL_POS_DB_CONNECTIONS", str(CAP))
    monkeypatch.setattr(psycopg, "connect", r.connect)
    monkeypatch.setattr(pos_device, "db_url", lambda: "postgresql://stand-in")
    monkeypatch.setattr(pos_device, "find_device", r.find)
    monkeypatch.setattr(pos_device, "_all_token_hashes", lambda: None)
    monkeypatch.setattr(
        push_apply, "apply_push", lambda *_, **__: PushResponse(results=[], server_time=NOW)
    )
    monkeypatch.setattr(sales_rules, "start_on_pairing", lambda *_: None)
    pos_device.connection_slots.cache_clear()
    pairing_slots.reset()
    pos_strangers.reset()
    pos_limits.reset()
    app.dependency_overrides[pos_connection] = r.connection
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        yield r
    finally:
        r.gate.set()
        app.dependency_overrides.clear()
        pos_device.connection_slots.cache_clear()
        pairing_slots.reset()
        pos_strangers.reset()
        pos_limits.reset()


def _client(address: str) -> TestClient:
    return TestClient(app, client=(address, 50000))


def push(address: str, token: str) -> Any:
    body = {"device_id": str(uuid4()), "location_id": str(uuid4()), "sent_at": NOW.isoformat()}
    headers = {"Authorization": f"Bearer {token}"}
    return _client(address).post("/v1/pos/sync/push", json=body, headers=headers)


def pairing(address: str, path: str = LOOKUP) -> Any:
    body: dict[str, Any] = {"code": new_pairing_token()}
    if path == PAIR:
        body |= {
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "1.0.0",
            "retry_secret": secrets.token_urlsafe(32),
        }
    return _client(address).post(path, json=body)


def _flood(rig: Rig, n: int, send: Any) -> tuple[list[threading.Thread], list[int]]:
    """`n` requests at once, each from its own network (an IPv6 /48 each: one /48's /64s count
    as one, #603): returns once every one is holding a connection or answered."""
    answers: list[int] = []
    start = rig.inside

    def one(k: int) -> None:
        answers.append(send(f"2001:db8:{k:x}::1").status_code)

    threads = [threading.Thread(target=one, args=(k,), daemon=True) for k in range(n)]
    for t in threads:
        t.start()
    deadline = time.monotonic() + WAIT_S
    while rig.inside - start + len(answers) < n and time.monotonic() < deadline:
        time.sleep(0.01)
    assert rig.inside - start + len(answers) == n, (rig.inside, answers)
    return threads, answers


def _finish(rig: Rig, threads: list[threading.Thread]) -> None:
    rig.gate.set()
    for t in threads:
        t.join(WAIT_S)


def _stranger(address: str) -> Any:
    return push(address, TOKEN_PREFIX + secrets.token_urlsafe(32))


@pytest.mark.parametrize("path", [LOOKUP, PAIR])
def test_a_pairing_flood_from_many_addresses_leaves_known_tablets_selling(
    rig: Rig, path: str
) -> None:
    tablet = rig.pair()
    assert push("198.51.100.20", tablet).status_code == 200  # seen once: known to this process
    threads, answers = _flood(rig, CAP, lambda address: pairing(address, path))

    for _ in range(5):
        answer = push("198.51.100.20", tablet)
        assert answer.status_code == 200, answer.text
    kept = pairing_slots.pairing_connections(CAP)
    assert rig.inside == kept, "only the pairing share is ever held at once"
    assert sorted(answers) == [503] * (CAP - kept)
    refused = pairing("192.0.2.99", path)
    assert refused.status_code == 503, refused.text
    assert refused.headers["Retry-After"] == str(pos_device.RETRY_AFTER)
    assert refused.json()["error"]["code"] == "unavailable"

    _finish(rig, threads)
    assert sorted(answers) == [404] * kept + [503] * (CAP - kept)
    assert pairing("192.0.2.100", path).status_code == 404, "every kept connection came back"


@pytest.mark.parametrize("path", [LOOKUP, PAIR])
def test_a_pairing_request_past_the_share_opens_no_connection(rig: Rig, path: str) -> None:
    threads, _ = _flood(rig, pairing_slots.pairing_connections(CAP), pairing)
    opened = rig.opened
    assert pairing("192.0.2.99", path).status_code == 503
    assert rig.opened == opened
    _finish(rig, threads)


def test_pairing_and_unknown_token_floods_together_leave_known_tablets_selling(rig: Rig) -> None:
    tablet = rig.pair()
    assert push("198.51.100.20", tablet).status_code == 200
    pairs, _ = _flood(rig, CAP, pairing)
    strangers, _ = _flood(rig, CAP, _stranger)
    held = pairing_slots.pairing_connections(CAP) + pos_strangers.stranger_connections(CAP)
    assert rig.inside == held
    for _ in range(CAP - held):  # every connection left is the tablets'
        assert push("198.51.100.20", tablet).status_code == 200
    _finish(rig, pairs + strangers)


@pytest.mark.parametrize("where", ["connect", "transaction"])
def test_a_failed_request_gives_its_pairing_slot_back(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    """The database down, or a lock wait cut short inside the transaction: each pairing request
    answers `503` and gives its slot back, so the whole share is there again afterwards."""

    def down(*_: object, **__: object) -> Any:
        raise psycopg.OperationalError("connection refused")

    rig.gate.set()
    if where == "connect":
        monkeypatch.setattr(psycopg, "connect", down)
    else:
        rig.fail = psycopg.errors.QueryCanceled("canceling statement due to lock timeout")
    for _ in range(CAP + 1):
        assert pairing("192.0.2.99").status_code == 503
    monkeypatch.setattr(psycopg, "connect", rig.connect)
    rig.fail = None
    rig.gate.clear()
    before = rig.inside  # the failed transactions went through the stand-in too
    threads, answers = _flood(rig, CAP, pairing)
    kept = pairing_slots.pairing_connections(CAP)
    assert rig.inside - before == kept, "the share, whole again, and no more"
    assert sorted(answers) == [503] * (CAP - kept)
    _finish(rig, threads)


def test_only_a_stored_pairing_makes_its_token_known(rig: Rig) -> None:
    """A refused or turned-away `pair` adds nothing to the tokens this process knows (#335's
    `MINTED_KEPT` newest), so a flood of them cannot push out a tablet that just paired."""
    rig.gate.set()
    assert pairing("192.0.2.99", PAIR).status_code == 404
    rig.gate.clear()
    threads, _ = _flood(rig, pairing_slots.pairing_connections(CAP), pairing)
    assert pairing("192.0.2.99", PAIR).status_code == 503
    _finish(rig, threads)
    assert pos_strangers.minted() == 0

    rig.outcome = "paired"
    answer = pairing("192.0.2.99", PAIR)
    assert answer.status_code == 201, answer.text
    token = answer.json()["device_token"]
    assert pos_strangers.minted() == 1
    assert pos_strangers.knows(pos_device.token_hash(token))


@pytest.mark.parametrize(
    ("cap", "kept"), [(1, 1), (2, 1), (3, 1), (4, 1), (5, 1), (10, 2), (100, 20)]
)
def test_the_pairing_share(cap: int, kept: int) -> None:
    assert pairing_slots.pairing_connections(cap) == kept
    if cap >= 3:  # room for one tablet next to both shares
        assert kept + pos_strangers.stranger_connections(cap) < cap
