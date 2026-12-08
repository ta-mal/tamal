"""TM-330: per-tablet rate limits on `/v1/pos/*` (docs/tamal/03-api-contract.md section 2: any
operation may answer `429 rate_limited` with `Retry-After`).

No database: the connection is a stand-in and the token lookup is a table of this file, so what
is under test is only the limit. A snapshot or a pull that gets past the limit answers `404` (the
device's location is not the one asked for), a push gets past it to a stand-in `apply_push`.

- A busy restaurant's tablet, timed as the app syncs (a push at most every second, a pull after
  each and every 5 s, pages back to back), never gets a `429`.
- A flood gets `429` with `Retry-After`, and once that wait is over the tablet goes on.
- The limits are per tablet (its token), never per address: every tablet sits behind one proxy.
- Once a tablet is over its limit, its requests are answered before a connection is opened, and
  a push before its body is read. A token the server does not know is never counted.
"""

import datetime as dt
import math
import secrets
from collections.abc import Iterator
from typing import Annotated, Any
from uuid import UUID, uuid4

import pytest
from fastapi import Depends
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.pos import push_apply
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import pos_limits
from mermia_api.v1.errors import unauthenticated
from mermia_api.v1.pos_device import (
    PosConnection,
    PosDevice,
    device_token,
    new_device_token,
    pos_connection,
    pos_secrets,
    this_device,
)
from tamal_contracts.sync import PushResponse

ELSEWHERE = uuid4()  # the location every request asks for: never the device's own
SNAPSHOT = f"/v1/pos/snapshot?location_id={ELSEWHERE}"
PULL = f"/v1/pos/sync/pull?location_id={ELSEWHERE}&cursor=c1.0.00000000"
PUSH = "/v1/pos/sync/push"
NOW = dt.datetime(2026, 12, 8, 14, 0, tzinfo=dt.UTC)


class Clock:
    """The limiter's clock, moved by the test."""

    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def wait(self, seconds: float) -> None:
        self.t += seconds


def _device() -> PosDevice:
    return PosDevice(
        id=uuid4(),
        tenant_id=uuid4(),
        location_id=uuid4(),
        verifier_key_salt=b"salt",
        verifier_key_version=1,
    )


class Tablets:
    """Paired tablets by token; the token lookup of the routes reads this, and counts."""

    def __init__(self) -> None:
        self.by_token: dict[str, PosDevice] = {}
        self.lookups = 0

    def pair(self) -> str:
        token = new_device_token()
        self.by_token[token] = _device()
        return token

    def find(self, token: Annotated[str, Depends(device_token)], _conn: PosConnection) -> PosDevice:
        """Stands in for `pos_device.this_device`: a connection, then the token's device."""
        self.lookups += 1
        found = self.by_token.get(token)
        if found is None:
            raise unauthenticated()
        return found


def _stand_in_connection() -> Iterator[object]:
    yield object()


def _no_database() -> Iterator[object]:
    raise AssertionError("this request must be answered before a connection is opened")
    yield  # pragma: no cover


def _pushed(*_: object, **__: object) -> PushResponse:
    return PushResponse(results=[], server_time=NOW)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(pos_limits, "now", c)
    pos_limits.reset()
    return c


@pytest.fixture
def tablets(monkeypatch: pytest.MonkeyPatch) -> Tablets:
    t = Tablets()
    monkeypatch.setattr(push_apply, "apply_push", _pushed)
    return t


@pytest.fixture
def api(clock: Clock, tablets: Tablets) -> Iterator[TestClient]:
    app.dependency_overrides[pos_connection] = _stand_in_connection
    app.dependency_overrides[this_device] = tablets.find
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()
        pos_limits.reset()


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def push(api: TestClient, token: str) -> Any:
    body = {"device_id": str(uuid4()), "location_id": str(uuid4()), "sent_at": NOW.isoformat()}
    return api.post(PUSH, json=body, headers=_auth(token))


def pull(api: TestClient, token: str) -> Any:
    return api.get(PULL, headers=_auth(token))


def snapshot(api: TestClient, token: str) -> Any:
    return api.get(SNAPSHOT, headers=_auth(token))


PASSED = {"push": 200, "pull": 404, "snapshot": 404}
"""What each route answers once past the limit: see the module's docstring."""


def _passes(kind: str, answer: Any) -> None:
    assert answer.status_code == PASSED[kind], (kind, answer.status_code, answer.text)


def _limited(answer: Any) -> int:
    """The answer is the contract's `429`; its `Retry-After` in seconds."""
    assert answer.status_code == 429, answer.text
    error = answer.json()["error"]
    assert error["code"] == "rate_limited"
    assert error["message"] and error["message_es"] and error["request_id"]
    retry_after: str = answer.headers["Retry-After"]
    assert retry_after.isdigit() and int(retry_after) >= 1
    return int(retry_after)


# A busy restaurant never meets a limit ----------------------------------------------------------


def test_a_tablet_in_a_rush_never_gets_429(api: TestClient, tablets: Tablets, clock: Clock) -> None:
    """Harder than any rush: the app pushes at most once a second (it waits up to 1 s for more
    changes, `PUSH_LATEST_MS`), pulls after every push and every 5 s while in front, and catches
    up in pages back to back. Here it pairs, takes a snapshot, catches up 40 pages, then pushes
    every second for 10 minutes with a pull after each and a poll every 5 s, is told to reset
    twice (a snapshot each), and drains a backlog of 20 pushes in a row (`MOST_BATCHES`)."""
    token = tablets.pair()
    _passes("snapshot", snapshot(api, token))
    for _ in range(40):
        _passes("pull", pull(api, token))
        clock.wait(0.2)
    for second in range(600):
        _passes("push", push(api, token))
        _passes("pull", pull(api, token))
        if second % 5 == 0:
            _passes("pull", pull(api, token))
        if second in (200, 400):
            _passes("snapshot", snapshot(api, token))
        clock.wait(1)
    for _ in range(20):
        _passes("push", push(api, token))
        clock.wait(0.1)
    _passes("pull", pull(api, token))


def test_every_tablet_of_a_busy_location_keeps_its_own_budget(
    api: TestClient, tablets: Tablets, clock: Clock
) -> None:
    """Eight tablets behind one address, each at the rush pace: none waits for another."""
    tokens = [tablets.pair() for _ in range(8)]
    for _ in range(120):
        for token in tokens:
            _passes("push", push(api, token))
            _passes("pull", pull(api, token))
        clock.wait(1)


# A flood ----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "send", "limit"),
    [
        ("push", push, pos_limits.PUSH),
        ("pull", pull, pos_limits.PULL),
        ("snapshot", snapshot, pos_limits.SNAPSHOT),
    ],
)
def test_a_flood_gets_429_with_retry_after_and_the_tablet_goes_on_after_it(
    api: TestClient, tablets: Tablets, clock: Clock, kind: str, send: Any, limit: Any
) -> None:
    token = tablets.pair()
    for _ in range(limit.most):
        _passes(kind, send(api, token))
    wait = _limited(send(api, token))
    assert wait == limit.window_s, "all of them came at once: the oldest leaves a window later"
    clock.wait(wait - 1)
    assert _limited(send(api, token)) == 1, "Retry-After counts down"
    clock.wait(1)
    _passes(kind, send(api, token))


def test_retry_after_is_when_the_oldest_request_leaves_the_window(
    api: TestClient, tablets: Tablets, clock: Clock
) -> None:
    token = tablets.pair()
    window = pos_limits.PUSH.window_s
    _passes("push", push(api, token))
    clock.wait(window / 2 + 0.4)
    for _ in range(pos_limits.PUSH.most - 1):
        _passes("push", push(api, token))
    assert _limited(push(api, token)) == math.ceil(window / 2 - 0.4)


def test_refused_requests_are_not_counted(api: TestClient, tablets: Tablets, clock: Clock) -> None:
    """A tablet that keeps sending while it waits still gets through once its wait is over."""
    token = tablets.pair()
    for _ in range(pos_limits.PUSH.most):
        push(api, token)
    for _ in range(500):
        wait = _limited(push(api, token))
    clock.wait(wait)
    _passes("push", push(api, token))


# Per tablet -------------------------------------------------------------------------------------


def test_the_limits_are_per_tablet_and_per_route(
    api: TestClient, tablets: Tablets, clock: Clock
) -> None:
    flooding, other = tablets.pair(), tablets.pair()
    for _ in range(pos_limits.PUSH.most):
        push(api, flooding)
    _limited(push(api, flooding))
    _passes("push", push(api, other))
    _passes("pull", pull(api, flooding))  # its pulls and snapshots have budgets of their own
    _passes("snapshot", snapshot(api, flooding))


def test_a_re_paired_tablet_starts_a_new_budget(
    api: TestClient, tablets: Tablets, clock: Clock
) -> None:
    """The limit follows the token: pairing again gives a new one (the old one is revoked)."""
    old = tablets.pair()
    for _ in range(pos_limits.SNAPSHOT.most):
        snapshot(api, old)
    _limited(snapshot(api, old))
    new = new_device_token()
    tablets.by_token[new] = tablets.by_token.pop(old)
    _passes("snapshot", snapshot(api, new))


# Before the database ----------------------------------------------------------------------------


@pytest.mark.parametrize(("kind", "send"), [("push", push), ("pull", pull), ("snapshot", snapshot)])
def test_a_tablet_over_its_limit_is_answered_before_a_connection(
    api: TestClient, tablets: Tablets, kind: str, send: Any
) -> None:
    token = tablets.pair()
    limit = {"push": pos_limits.PUSH, "pull": pos_limits.PULL, "snapshot": pos_limits.SNAPSHOT}
    for _ in range(limit[kind].most):
        send(api, token)
    lookups = tablets.lookups
    app.dependency_overrides[pos_connection] = _no_database
    _limited(send(api, token))
    assert tablets.lookups == lookups, "no token lookup either"


def test_a_push_over_its_limit_is_answered_before_its_body_is_read(
    api: TestClient, tablets: Tablets
) -> None:
    token = tablets.pair()
    for _ in range(pos_limits.PUSH.most):
        push(api, token)

    def chunks() -> Iterator[bytes]:
        raise AssertionError("the body must not be read")
        yield b""  # pragma: no cover

    _limited(api.post(PUSH, content=chunks(), headers=_auth(token)))


def test_a_token_the_server_does_not_know_is_never_counted(
    api: TestClient, tablets: Tablets
) -> None:
    """Random tokens are `401` every time (each costs one lookup, under the connection cap) and
    leave nothing behind in the limiter: only a paired tablet's requests are kept."""
    for _ in range(pos_limits.PUSH.most + 5):
        answer = push(api, new_device_token())
        assert answer.status_code == 401, answer.text
    stranger = new_device_token()
    for _ in range(pos_limits.PULL.most + 5):
        assert pull(api, stranger).status_code == 401
    assert pos_limits.tracked() == 0


# The limiter alone ------------------------------------------------------------------------------


def test_old_entries_are_forgotten(clock: Clock) -> None:
    """A tablet that stopped syncing (un-paired, re-paired, switched off) is dropped from memory
    once its window has passed."""
    limiter = pos_limits.DeviceLimiter(pos_limits.Limit("test", most=3, window_s=60))
    for n in range(50):
        assert limiter.take(f"tablet {n}", UUID(int=n)) == 0
    clock.wait(61)
    assert limiter.take("another", UUID(int=99)) == 0
    assert limiter.tracked() == 1
