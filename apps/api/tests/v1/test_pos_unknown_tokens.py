"""#335: well-formed device tokens the server does not know, limited by the caller's address on
`/v1/pos/*` (docs/tamal/03-api-contract.md section 2: any operation may answer `429
rate_limited` with `Retry-After`).

No database: the connection is a stand-in that counts, and the token lookup and the load of every
token hash read a table of this file. A snapshot or a pull that gets through answers `404` (the
device's location is not the one asked for), a push gets through to a stand-in `apply_push`.

- A flood of unknown tokens from one address gets `429` once it passes the limit, before a
  connection is opened and before a push's body is read.
- A tablet the server knows is never held back, at that same address too: seen by this process,
  paired through it, or only in the database (paired before a restart).
- Other addresses, and the same address once its window has passed, are looked up as before.
"""

import datetime as dt
import logging
import secrets
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.pos import push_apply
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import pin_tokens, pos_device, pos_limits, pos_strangers
from mermia_api.v1.errors import ApiError, unauthenticated
from mermia_api.v1.pos_device import (
    TOKEN_PREFIX,
    PosDevice,
    device_revoked,
    new_device_token,
    pos_connection,
    pos_secrets,
    token_hash,
)
from tamal_contracts.common import ErrorCode
from tamal_contracts.sync import PushResponse

ELSEWHERE = uuid4()
SNAPSHOT = f"/v1/pos/snapshot?location_id={ELSEWHERE}"
PULL = f"/v1/pos/sync/pull?location_id={ELSEWHERE}&cursor=c1.0.00000000"
PUSH = "/v1/pos/sync/push"
NOW = dt.datetime(2026, 12, 11, 14, 0, tzinfo=dt.UTC)
ROUTER = "203.0.113.7"  # one restaurant's router: every tablet there, and the flood, behind it


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def wait(self, seconds: float) -> None:
        self.t += seconds


def _token() -> str:
    """A token of the issued shape that this process never minted: a stranger's, or a tablet
    paired before a restart."""
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


class Rig:
    """The device rows by token (`None` once un-paired), read by the lookup and by the load of
    every hash; each counts, and so do the connections opened."""

    def __init__(self) -> None:
        self.rows: dict[str, PosDevice | None] = {}
        self.lookups = 0
        self.loads = 0
        self.opened = 0

    def pair(self, token: str | None = None) -> str:
        token = token or _token()
        self.rows[token] = PosDevice(uuid4(), uuid4(), uuid4(), b"salt", 1)
        return token

    def find(self, _conn: object, token: str) -> PosDevice:
        self.lookups += 1
        if token not in self.rows:
            raise unauthenticated()
        device = self.rows[token]
        if device is None:
            raise device_revoked()
        return device

    def hashes(self) -> list[str]:
        """The paired ones, as `pos_device._all_token_hashes`."""
        self.loads += 1
        return [token_hash(t) for t, device in self.rows.items() if device is not None]

    def connection(self) -> Iterator[object]:
        self.opened += 1
        yield object()


def _pushed(*_: object, **__: object) -> PushResponse:
    return PushResponse(results=[], server_time=NOW)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    c = Clock()
    monkeypatch.setattr(pos_strangers, "now", c)
    monkeypatch.setattr(pos_limits, "now", c)
    pos_strangers.reset()
    pos_limits.reset()
    return c


@pytest.fixture
def rig(monkeypatch: pytest.MonkeyPatch, clock: Clock) -> Iterator[Rig]:
    r = Rig()
    monkeypatch.setattr(pos_device, "find_device", r.find)
    monkeypatch.setattr(pos_device, "_all_token_hashes", r.hashes)
    monkeypatch.setattr(push_apply, "apply_push", _pushed)
    app.dependency_overrides[pos_connection] = r.connection
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        yield r
    finally:
        app.dependency_overrides.clear()
        pos_strangers.reset()
        pos_limits.reset()


def _client(address: str = ROUTER) -> TestClient:
    return TestClient(app, client=(address, 50000))


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def push(api: TestClient, token: str) -> Any:
    body = {"device_id": str(uuid4()), "location_id": str(uuid4()), "sent_at": NOW.isoformat()}
    return api.post(PUSH, json=body, headers=_auth(token))


def pull(api: TestClient, token: str) -> Any:
    return api.get(PULL, headers=_auth(token))


def snapshot(api: TestClient, token: str) -> Any:
    return api.get(SNAPSHOT, headers=_auth(token))


PASSED = {push: 200, pull: 404, snapshot: 404}


def _passes(send: Any, answer: Any) -> None:
    assert answer.status_code == PASSED[send], answer.text


def _unknown(answer: Any) -> None:
    assert answer.status_code == 401, answer.text
    assert answer.json()["error"]["code"] == "unauthenticated"


def _limited(answer: Any) -> int:
    """The contract's `429`; its `Retry-After` in seconds."""
    assert answer.status_code == 429, answer.text
    error = answer.json()["error"]
    assert error["code"] == "rate_limited"
    assert error["message"] and error["message_es"] and error["request_id"]
    retry_after: str = answer.headers["Retry-After"]
    assert retry_after.isdigit() and int(retry_after) >= 1
    return int(retry_after)


def _flood(api: TestClient) -> None:
    """As many unknown tokens as the limit lets through: each one is looked up and is `401`."""
    for _ in range(pos_strangers.MOST):
        _unknown(push(api, _token()))


# A flood ----------------------------------------------------------------------------------------


@pytest.mark.parametrize("send", [push, pull, snapshot])
def test_a_flood_of_unknown_tokens_is_held_back_before_a_connection(rig: Rig, send: Any) -> None:
    api = _client()
    _flood(api)
    lookups, opened = rig.lookups, rig.opened
    for _ in range(200):
        _limited(send(api, _token()))
    assert (rig.lookups, rig.opened) == (lookups, opened), "no lookup, no connection"
    assert rig.loads == 1, "one load of the known hashes, not one per request"


def test_a_held_back_push_is_answered_before_its_body_is_read(rig: Rig) -> None:
    api = _client()
    _flood(api)

    def chunks() -> Iterator[bytes]:
        raise AssertionError("the body must not be read")
        yield b""  # pragma: no cover

    _limited(api.post(PUSH, content=chunks(), headers=_auth(_token())))


def test_the_address_is_looked_up_again_once_its_window_has_passed(rig: Rig, clock: Clock) -> None:
    """Refused requests are not counted: a stale tablet that keeps asking gets its `401` (and
    goes back to pairing) once the window of the ones that were looked up has passed."""
    api = _client()
    _flood(api)
    for _ in range(100):
        _limited(push(api, _token()))
        clock.wait(0.5)
    clock.wait(pos_strangers.WINDOW_S - 50)
    _unknown(push(api, _token()))


def test_another_address_is_not_held_back(rig: Rig) -> None:
    _flood(_client())
    _unknown(push(_client("198.51.100.20"), _token()))


def test_an_ipv6_caller_counts_per_64(rig: Rig) -> None:
    """One subscriber usually holds a whole /64: changing the last bits is the same caller."""
    for n in range(pos_strangers.MOST):
        _unknown(push(_client(f"2001:db8:1:2::{n + 1:x}"), _token()))
    _limited(push(_client("2001:db8:1:2:ffff::1"), _token()))
    _unknown(push(_client("2001:db8:1:3::1"), _token()))


SITE_TOTAL = 40  # a /48's ceiling: twice one /64's 20 (#583)


def _site(n: int, last: int = 1) -> str:
    """An address in /64 number `n` of the /48 `2001:db8:a`."""
    return f"2001:db8:a:{n:x}::{last:x}"


def test_a_neighbour_going_through_the_64s_of_one_48_is_held_back_as_a_whole(rig: Rig) -> None:
    """#583: one IPv6 /48 has 65,536 /64s; each gets 20 lookups a minute, so the /48 as a whole
    gets 40, however many /64s it goes through."""
    for n in range(SITE_TOTAL):
        _unknown(push(_client(_site(n // 20)), _token()))  # two /64s, 20 each: at the ceiling
    lookups = rig.lookups
    for n in range(2, 12):  # a /64 that never sent one
        _limited(push(_client(_site(n)), _token()))
    assert rig.lookups == lookups, "no lookup for a /64 inside a /48 that is at its ceiling"
    _unknown(push(_client("2001:db8:b::1"), _token()))  # another /48 is looked up as before


def test_a_48_is_looked_up_again_once_its_window_has_passed(rig: Rig, clock: Clock) -> None:
    for n in range(SITE_TOTAL):
        _unknown(push(_client(_site(n // 20)), _token()))
    wait = _limited(push(_client(_site(5)), _token()))
    assert wait <= pos_strangers.WINDOW_S
    clock.wait(pos_strangers.WINDOW_S + 1)
    _unknown(push(_client(_site(5)), _token()))


def test_a_tablet_the_server_knows_is_not_held_back_by_its_48(rig: Rig) -> None:
    tablet = rig.pair()
    for n in range(SITE_TOTAL):
        _unknown(push(_client(_site(n // 20)), _token()))
    _limited(push(_client(_site(7)), _token()))
    _passes(push, push(_client(_site(7)), tablet))  # paired before a restart: found by the load


def test_an_ipv4_address_has_no_ceiling_beyond_its_own(rig: Rig) -> None:
    """Nothing groups IPv4 addresses: a caller's own 20 is all it gets, as before."""
    for n in range(SITE_TOTAL):
        _unknown(push(_client(f"198.51.100.{n + 1}"), _token()))
    _unknown(push(_client("198.51.100.200"), _token()))


# The warning names the limit that fired (#1055) -------------------------------------------------


def _held_back_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [
        r.getMessage()
        for r in caplog.records
        if r.getMessage().startswith("pos.token_unknown_held_back")
    ]


def test_the_warning_names_the_48_when_the_48_total_fired(
    rig: Rig, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    monkeypatch.setattr(pos_device, "server_secrets", lambda: keys)
    for n in range(SITE_TOTAL):
        _unknown(push(_client(_site(n // 20)), _token()))
    with caplog.at_level(logging.WARNING, logger=pos_device.__name__):
        token = _token()
        _limited(push(_client(_site(5, 0xBEEF)), token))  # a /64 that never sent one
    (line,) = _held_back_lines(caplog)
    assert "limit=48" in line
    assert f"site={keys.pairing_address('2001:db8:a::/48')}" in line
    assert "address=" + keys.pairing_address(pos_strangers.address_key(_site(5))) in line
    for secret in (token, "2001:db8", "::beef"):  # a colon: a hex digest never holds one
        assert secret not in caplog.text, "never the token nor the address itself"


def test_the_warning_names_the_64_when_the_64_fired(
    rig: Rig, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    keys = ServerSecrets({1: secrets.token_bytes(32)})
    monkeypatch.setattr(pos_device, "server_secrets", lambda: keys)
    for _ in range(pos_strangers.MOST):
        _unknown(push(_client(_site(1)), _token()))
    with caplog.at_level(logging.WARNING, logger=pos_device.__name__):
        _limited(push(_client(_site(1)), _token()))
    (line,) = _held_back_lines(caplog)
    assert "limit=64" in line
    assert f"site={keys.pairing_address('2001:db8:a::/48')}" in line


def test_the_warning_for_an_ipv4_address_has_its_own_limit_and_no_site(
    rig: Rig, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        pos_device, "server_secrets", lambda: ServerSecrets({1: secrets.token_bytes(32)})
    )
    _flood(_client())
    with caplog.at_level(logging.WARNING, logger=pos_device.__name__):
        _limited(push(_client(), _token()))
    (line,) = _held_back_lines(caplog)
    assert "limit=address" in line
    assert "site=-" in line


# PIN session tokens go through the /48 total too (#590, #583) -----------------------------------


class _Conn:
    """A stand-in connection: the lookup is `pin_tokens._find`, patched below."""

    def __enter__(self) -> "_Conn":
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def transaction(self) -> "_Conn":
        return self

    def execute(self, *_: object) -> None:
        return None


def _pin_token() -> str:
    return pin_tokens.TOKEN_PREFIX + secrets.token_urlsafe(32)


def _pin(host: str, token: str | None = None) -> int:
    """`pin_tokens.holder_of` from `host`: 401 for a token no row has, else the 429's wait."""
    try:
        pin_tokens.holder_of("postgresql://stand-in", token or _pin_token(), host)
    except ApiError as e:
        if e.body.code is ErrorCode.rate_limited:
            return int(e.headers["Retry-After"])
        assert e.status == 401
        return 0
    raise AssertionError("no row: the lookup must refuse")


@pytest.fixture
def pin_rig(monkeypatch: pytest.MonkeyPatch, clock: Clock) -> Iterator[None]:
    def nobody(_conn: object, _token: str) -> None:
        raise unauthenticated()

    monkeypatch.setattr(pin_tokens, "_connect", lambda _url: _Conn())
    monkeypatch.setattr(pin_tokens, "_find", nobody)
    monkeypatch.setattr(pin_tokens, "_live_hashes", lambda _url: [])
    try:
        yield
    finally:
        pos_strangers.reset()


def test_pin_tokens_of_one_48_are_held_back_as_a_whole(pin_rig: None) -> None:
    """Two /64s, 20 unknown PIN tokens each, are the /48's 40: a third /64 that never sent one is
    refused with `429`, while another /48 and the device-token limiter are untouched."""
    for n in range(SITE_TOTAL):
        assert _pin(_site(n // 20)) == 0
    for n in range(2, 7):
        assert _pin(_site(n)) >= 1, "a /64 inside a /48 at its ceiling"
    assert _pin("2001:db8:b::1") == 0, "another /48 is looked up as before"


# Known tablets are never held back --------------------------------------------------------------


def test_a_tablet_this_server_has_seen_keeps_selling_behind_a_flooding_router(
    rig: Rig, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = _client()
    tablet = rig.pair()
    _passes(push, push(api, tablet))
    loads: list[int] = []

    def nothing_in_the_database() -> list[str]:  # only this process's memory knows the tablet
        loads.append(1)
        return []

    monkeypatch.setattr(pos_device, "_all_token_hashes", nothing_in_the_database)
    _flood(api)
    for _ in range(60):
        _limited(push(api, _token()))
        _passes(push, push(api, tablet))  # its lookup found it once: no load needed for it
        _passes(pull, pull(api, tablet))
        clock.wait(1)
    _passes(snapshot, snapshot(api, tablet))
    assert len(loads) <= 60 / pos_strangers.RELOAD_S, "at most one load every RELOAD_S seconds"


def test_a_tablet_paired_through_this_server_is_never_held_back(rig: Rig) -> None:
    """Pairing keeps its stored token here (`pos_device.paired`): known before its first
    request."""
    api = _client()
    _flood(api)
    _limited(push(api, _token()))  # the flood's load happened before the pairing
    tablet = rig.pair(new_device_token())
    pos_device.paired(tablet, uuid4())
    _passes(snapshot, snapshot(api, tablet))
    _passes(push, push(api, tablet))


def test_a_tablet_paired_before_a_restart_is_found_in_the_database(rig: Rig) -> None:
    """This process never saw it: the load of every hash finds it before it could be refused."""
    api = _client()
    _flood(api)
    tablet = rig.pair()
    lookups = rig.lookups
    _passes(push, push(api, tablet))
    assert rig.loads == 1
    assert rig.lookups == lookups + 1, "then looked up as always"


def test_an_unpaired_token_counts_like_an_unknown_one(rig: Rig) -> None:
    """A stolen tablet's token once un-paired: no per-tablet limit counts it (it finds no paired
    device), so its address does. Under the limit it still hears `device_revoked`."""
    api = _client()
    stolen = rig.pair()
    _passes(push, push(api, stolen))
    rig.rows[stolen] = None
    for _ in range(pos_strangers.MOST):
        answer = push(api, stolen)
        assert answer.status_code == 401, answer.text
        assert answer.json()["error"]["code"] == "device_revoked"
    lookups = rig.lookups
    _limited(push(api, stolen))
    assert rig.lookups == lookups


# Retry-After ------------------------------------------------------------------------------------


def test_retry_after_is_the_window_once_a_load_did_not_find_the_token(
    rig: Rig, clock: Clock
) -> None:
    api = _client()
    _flood(api)
    clock.wait(10)
    assert _limited(push(api, _token())) == pos_strangers.WINDOW_S - 10
    assert rig.loads == 1


def test_a_token_that_comes_while_a_load_runs_waits_for_the_next_one(rig: Rig) -> None:
    """Nobody waits for a load (under a flood that would hold the thread pool): a token that
    comes while it runs is told to come back for the next one, in at most `RELOAD_S`."""
    _flood(_client())
    during: list[pos_strangers.Refusal | None] = []

    def slow_load() -> list[str]:
        during.append(pos_strangers.check(ROUTER, token_hash(_token()), rig.hashes))
        return rig.hashes()

    first = pos_strangers.check(ROUTER, token_hash(_token()), slow_load)
    assert first is not None and first.seconds == pos_strangers.WINDOW_S
    assert during[0] is not None and 1 <= during[0].seconds <= pos_strangers.RELOAD_S
    assert rig.loads == 1, "the one that came during the load did not start another"


def test_a_failed_load_refuses_and_the_next_one_finds_the_tablet(
    rig: Rig, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No free connection (or the database down) for the load: the tablet's own lookup would
    have failed too, so it is told to come back in at most `RELOAD_S` seconds."""
    api = _client()
    _flood(api)
    tablet = rig.pair()
    monkeypatch.setattr(pos_device, "_all_token_hashes", lambda: None)
    wait = _limited(push(api, tablet))
    assert wait <= pos_strangers.RELOAD_S
    monkeypatch.setattr(pos_device, "_all_token_hashes", rig.hashes)
    clock.wait(wait)
    _passes(push, push(api, tablet))


def test_a_known_token_whose_row_is_gone_counts_again(rig: Rig) -> None:
    """A database reset: the token is `401`, counted, and no longer skips the address limit."""
    api = _client()
    tablet = rig.pair()
    _passes(push, push(api, tablet))
    del rig.rows[tablet]
    for _ in range(pos_strangers.MOST):
        _unknown(push(api, tablet))
    _limited(push(api, tablet))


# The limiter alone ------------------------------------------------------------------------------


def test_addresses_with_nothing_in_their_window_are_forgotten(clock: Clock) -> None:
    for n in range(50):
        pos_strangers.count(f"192.0.2.{n}")
    assert pos_strangers.tracked() == 50
    clock.wait(pos_strangers.WINDOW_S + 1)
    pos_strangers.count("192.0.2.200")
    assert pos_strangers.tracked() == 1


def test_minted_tokens_are_kept_up_to_a_bound(clock: Clock) -> None:
    """Every stored pairing keeps its token: memory stays bounded."""
    for _ in range(pos_strangers.MINTED_KEPT + 10):
        pos_device.paired(new_device_token(), uuid4())
    assert pos_strangers.minted() == pos_strangers.MINTED_KEPT


@pytest.mark.parametrize(
    ("host", "key"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"),
        ("::ffff:203.0.113.7", "203.0.113.7"),
        ("fe80::1%eth0", "fe80::/64"),
        ("testclient", "testclient"),
    ],
)
def test_the_address_key(host: str, key: str) -> None:
    assert pos_strangers.address_key(host) == key
