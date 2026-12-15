"""#603: what two addresses can do to the pairing share (2 of the 10 POS connections) after #598.

- **One request at a time per network.** An IPv6 caller counts per /48 for the one-at-a-time
  rule, so two /64s of one /48 sending back to back hold one pairing connection, not both.
- **A budget per caller, a ceiling per /48** (#958). Each caller (an IPv4 address, an IPv6 /64)
  may start `PER_MINUTE`, and an IPv6 /48 `PER_MINUTE_SITE` over its /64s, pairing requests
  that took a connection in any `WINDOW_S` seconds; past it, `429` with `Retry-After` before
  the share. So two IPv4 addresses sending back to back hold the share only
  for their budget's few transactions a minute, and a flood needs many more addresses.

The rig is #594's (`test_pairing_flood`): the real `pos_connection` and slots, with a stand-in
for `psycopg.connect` that waits until the test lets it go.
"""

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from test_pairing_flood import CAP, LOOKUP, PAIR, Rig, _finish, pairing, rig
from test_pairing_one_address import _burst

from mermia_api.v1 import pairing_slots, pos_device

__all__ = ["rig"]  # the fixture, used by name


class _Clock:
    def __init__(self) -> None:
        self.at = 1_000.0

    def __call__(self) -> float:
        return self.at


@pytest.fixture
def clock(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> Iterator[_Clock]:
    c = _Clock()
    monkeypatch.setattr(pairing_slots, "now", c, raising=False)
    rig.gate.set()  # each request answers at once: what counts is how many start
    yield c


@pytest.mark.parametrize(
    ("host", "key"),
    [
        ("2001:db8:1:2::1", "2001:db8:1::/48"),
        ("2001:db8:1:ffff:1:2:3:4", "2001:db8:1::/48"),
        ("::ffff:192.0.2.7", "192.0.2.7"),
        ("192.0.2.7", "192.0.2.7"),
        ("testclient", "testclient"),
    ],
)
def test_the_network_a_pairing_caller_counts_under(host: str, key: str) -> None:
    assert pairing_slots.network_key(host) == key


@pytest.mark.parametrize("path", [LOOKUP, PAIR])
def test_two_64s_of_one_48_back_to_back_leave_a_connection_to_another_address(
    rig: Rig, path: str
) -> None:
    threads, answers = _burst(rig, ["2001:db8:1:2::1", "2001:db8:1:3::1"] * CAP, path)
    assert rig.inside == 1, "one request per /48 holds a pairing connection"
    assert sorted(answers) == [429] * (2 * CAP - 1)

    others, _ = _burst(rig, ["192.0.2.1"], path)  # another restaurant pairs meanwhile
    assert rig.inside == 2, "a pairing connection was free for another address"
    _finish(rig, threads + others)
    assert pairing_slots.addresses_in_flight() == 0


@pytest.mark.parametrize("path", [LOOKUP, PAIR])
def test_two_ipv4_addresses_back_to_back_are_held_to_their_budget(
    rig: Rig, clock: _Clock, path: str
) -> None:
    most = pairing_slots.PER_MINUTE
    for address in ("198.51.100.7", "198.51.100.8"):
        for _ in range(most):
            assert pairing(address, path).status_code == 404
        opened = rig.opened
        refused = pairing(address, path)
        assert refused.status_code == 429, refused.text
        assert refused.headers["Retry-After"] == str(pairing_slots.WINDOW_S)
        assert refused.json()["error"]["code"] == "rate_limited"
        assert rig.opened == opened, "turned away before the share: no connection"

    assert pairing("192.0.2.1", path).status_code == 404, "another address still pairs"

    clock.at += 30
    answer = pairing("198.51.100.7", path)
    assert answer.status_code == 429
    assert answer.headers["Retry-After"] == str(pairing_slots.WINDOW_S - 30)
    clock.at += 30
    assert pairing("198.51.100.7", path).status_code == 404, "its oldest left the window"


def test_a_64_spending_its_budget_leaves_a_neighbours_64_of_the_same_48_alone(
    rig: Rig, clock: _Clock
) -> None:
    """#958: a neighbour in the restaurant's /48 spends its own /64's 20 a minute, not the
    restaurant's."""
    for _ in range(pairing_slots.PER_MINUTE):
        assert pairing("2001:db8:1:1::1").status_code == 404
    refused = pairing("2001:db8:1:1::2")  # the same /64
    assert refused.status_code == 429, refused.text
    assert refused.headers["Retry-After"] == str(pairing_slots.WINDOW_S)
    assert pairing("2001:db8:1:2::1").status_code == 404, "the restaurant's /64 still pairs"
    assert pairing("2001:db8:2::1").status_code == 404, "the next /48 has its own"


def test_a_48_has_a_ceiling_over_its_64s(rig: Rig, clock: _Clock) -> None:
    """#958: going through many /64s is no way past the /48's ceiling."""
    per_64 = pairing_slots.PER_MINUTE
    n = 0
    while n < pairing_slots.PER_MINUTE_SITE:
        for _ in range(min(per_64, pairing_slots.PER_MINUTE_SITE - n)):
            assert pairing(f"2001:db8:1:{n // per_64:x}::1").status_code == 404
            n += 1
    refused = pairing("2001:db8:1:ffff::1")  # a /64 with nothing of its own spent
    assert refused.status_code == 429, refused.text
    assert refused.headers["Retry-After"] == str(pairing_slots.WINDOW_S)
    assert pairing("2001:db8:2::1").status_code == 404, "the next /48 has its own"
    clock.at += pairing_slots.WINDOW_S
    assert pairing("2001:db8:1:ffff::1").status_code == 404, "its oldest left the window"


def test_a_request_the_48_ceiling_turns_away_spends_no_caller_budget(
    rig: Rig, clock: _Clock
) -> None:
    for k in range(pairing_slots.PER_MINUTE_SITE // pairing_slots.PER_MINUTE):
        for _ in range(pairing_slots.PER_MINUTE):
            assert pairing(f"2001:db8:1:{k:x}::1").status_code == 404
    for _ in range(pairing_slots.PER_MINUTE + 1):
        assert pairing("2001:db8:1:ffff::1").status_code == 429
    clock.at += pairing_slots.WINDOW_S
    for _ in range(pairing_slots.PER_MINUTE):
        assert pairing("2001:db8:1:ffff::1").status_code == 404, "its own budget was untouched"


def test_a_request_turned_away_by_the_full_share_spends_no_budget(rig: Rig, clock: _Clock) -> None:
    """Guard, not a regression test: a restaurant retrying while a flood holds the share is not
    held back further once the flood ends."""
    rig.gate.clear()
    kept = pairing_slots.pairing_connections(CAP)
    threads, _ = _burst(rig, [f"192.0.2.{n}" for n in range(kept)], LOOKUP)
    for _ in range(pairing_slots.PER_MINUTE + 1):
        assert pairing("198.51.100.7").status_code == 503
    _finish(rig, threads)
    assert pairing("198.51.100.7").status_code == 404


@pytest.mark.parametrize("why", ["database down", "every POS connection in use"])
def test_a_request_that_got_no_connection_spends_no_budget(
    rig: Rig, clock: _Clock, monkeypatch: pytest.MonkeyPatch, why: str
) -> None:
    """A restaurant's app retrying every `Retry-After` while the database is down, or while
    tablets hold every POS connection, still pairs once it comes back."""

    def down(*_: object, **__: object) -> Any:
        raise psycopg.OperationalError("connection refused")

    slots = pos_device.connection_slots()
    held = 0
    if why == "database down":
        monkeypatch.setattr(psycopg, "connect", down)
    else:
        while slots.acquire(blocking=False):
            held += 1
    for _ in range(pairing_slots.PER_MINUTE + 1):
        assert pairing("198.51.100.7").status_code == 503
    monkeypatch.setattr(psycopg, "connect", rig.connect)
    for _ in range(held):
        slots.release()
    assert pairing("198.51.100.7").status_code == 404


def test_networks_are_forgotten_once_their_window_passes(rig: Rig, clock: _Clock) -> None:
    for n in range(5):
        assert pairing(f"192.0.2.{n}").status_code == 404
    assert pairing_slots.networks_tracked() == 5
    clock.at += pairing_slots.WINDOW_S
    assert pairing("198.51.100.7").status_code == 404
    assert pairing_slots.networks_tracked() == 1, "only the newest is kept"


def test_an_ipv6_caller_is_tracked_under_its_64_and_its_48(rig: Rig, clock: _Clock) -> None:
    assert pairing("2001:db8:1:2::1").status_code == 404
    assert pairing_slots.networks_tracked() == 2
    clock.at += pairing_slots.WINDOW_S
    assert pairing("192.0.2.1").status_code == 404
    assert pairing_slots.networks_tracked() == 1
