"""#583: a flood of unknown device tokens spread over many addresses (a botnet, one IPv6 /48
going through its /64s) stays under the per-address limit of #335, yet must not take every POS
connection: tokens this process does not know share a few of them, and tablets it knows get the
rest.

No database: the connection is a stand-in that takes one of the real connection slots
(`TAMAL_POS_DB_CONNECTIONS`, 10 here), and the lookup of a token nobody paired waits until the
test lets it go, as a slow lookup under a flood would hold its connection.
"""

import datetime as dt
import secrets
import threading
import time
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.pos import push_apply
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import pos_device, pos_limits, pos_strangers
from mermia_api.v1.errors import unauthenticated
from mermia_api.v1.pos_device import TOKEN_PREFIX, PosDevice, pos_connection, pos_secrets
from tamal_contracts.sync import PushResponse

CAP = 10
NOW = dt.datetime(2026, 12, 11, 14, 0, tzinfo=dt.UTC)
WAIT_S = 20.0  # only a bound for a broken run: the threads get there in milliseconds


def _token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


class Rig:
    def __init__(self) -> None:
        self.rows: dict[str, PosDevice] = {}
        self.gate = threading.Event()
        self.lock = threading.Lock()
        self.inside = 0
        self.opened = 0
        self.loads = 0

    def pair(self) -> str:
        token = _token()
        self.rows[token] = PosDevice(uuid4(), uuid4(), uuid4(), b"salt", 1)
        return token

    def find(self, _conn: object, token: str) -> PosDevice:
        if token in self.rows:
            return self.rows[token]
        with self.lock:
            self.inside += 1
        self.gate.wait(WAIT_S)  # a slow lookup holds its connection
        raise unauthenticated()

    def hashes(self) -> list[str]:
        self.loads += 1
        return [pos_device.token_hash(t) for t in self.rows]

    def connection(self) -> Iterator[object]:
        with pos_device.connection_slot():
            with self.lock:
                self.opened += 1
            yield object()


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(pos_strangers, "now", c)
    monkeypatch.setattr(pos_limits, "now", c)
    return c


@pytest.fixture
def rig(monkeypatch: pytest.MonkeyPatch, clock: Clock) -> Iterator[Rig]:
    r = Rig()
    monkeypatch.setenv("TAMAL_POS_DB_CONNECTIONS", str(CAP))
    pos_device.connection_slots.cache_clear()
    pos_strangers.reset()
    pos_limits.reset()
    monkeypatch.setattr(pos_device, "find_device", r.find)
    monkeypatch.setattr(pos_device, "_all_token_hashes", r.hashes)
    monkeypatch.setattr(
        push_apply, "apply_push", lambda *_, **__: PushResponse(results=[], server_time=NOW)
    )
    app.dependency_overrides[pos_connection] = r.connection
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        yield r
    finally:
        r.gate.set()
        app.dependency_overrides.clear()
        pos_device.connection_slots.cache_clear()
        pos_strangers.reset()
        pos_limits.reset()


def push(address: str, token: str) -> Any:
    body = {"device_id": str(uuid4()), "location_id": str(uuid4()), "sent_at": NOW.isoformat()}
    api = TestClient(app, client=(address, 50000))
    return api.post("/v1/pos/sync/push", json=body, headers={"Authorization": f"Bearer {token}"})


def _flood(rig: Rig, n: int) -> tuple[list[threading.Thread], list[int]]:
    """`n` unknown tokens at once, each from its own address (one /48's /64s): returns once
    every one is in a lookup or answered."""
    answers: list[int] = []

    def one(k: int) -> None:
        answers.append(push(f"2001:db8:1:{k:x}::1", _token()).status_code)

    threads = [threading.Thread(target=one, args=(k,), daemon=True) for k in range(n)]
    for t in threads:
        t.start()
    deadline = time.monotonic() + WAIT_S
    while rig.inside + len(answers) < n and time.monotonic() < deadline:
        time.sleep(0.01)
    assert rig.inside + len(answers) == n, (rig.inside, answers)
    return threads, answers


def test_a_flood_from_many_addresses_leaves_known_tablets_selling(rig: Rig, clock: Clock) -> None:
    tablet = rig.pair()
    assert push("198.51.100.20", tablet).status_code == 200  # seen once: known to this process
    threads, answers = _flood(rig, CAP)

    for _ in range(5):
        answer = push("198.51.100.20", tablet)
        assert answer.status_code == 200, answer.text
    # Paired after the flood's refusals loaded every hash: only the database knows it
    before_restart = rig.pair()
    loads = rig.loads
    waited = push("198.51.100.21", before_restart)
    assert waited.status_code == 503, "no load due yet: its one short wait"
    assert waited.headers["Retry-After"] == str(pos_strangers.RELOAD_S)
    clock.t += pos_strangers.RELOAD_S  # the next load is due: it finds the tablet in the database
    assert push("198.51.100.21", before_restart).status_code == 200
    assert rig.loads == loads + 1
    stranger = push("192.0.2.99", _token())
    assert stranger.status_code == 503, stranger.text
    assert stranger.headers["Retry-After"] == str(pos_device.RETRY_AFTER)
    assert stranger.json()["error"]["code"] == "unavailable"

    kept = pos_strangers.stranger_connections(CAP)
    assert rig.inside == kept, "only the kept share is ever looked up at once"
    assert sorted(answers) == [503] * (CAP - kept)
    rig.gate.set()
    for t in threads:
        t.join(WAIT_S)
    assert sorted(answers) == [401] * kept + [503] * (CAP - kept)
    assert push("192.0.2.100", _token()).status_code == 401, "every kept connection came back"


def test_an_unknown_token_past_the_share_opens_no_connection(rig: Rig) -> None:
    threads, _ = _flood(rig, pos_strangers.stranger_connections(CAP))
    opened = rig.opened
    assert push("192.0.2.99", _token()).status_code == 503
    assert rig.opened == opened
    rig.gate.set()
    for t in threads:
        t.join(WAIT_S)


@pytest.mark.parametrize(("cap", "kept"), [(1, 1), (2, 1), (3, 1), (10, 3), (100, 30)])
def test_the_kept_share(cap: int, kept: int) -> None:
    assert pos_strangers.stranger_connections(cap) == kept
