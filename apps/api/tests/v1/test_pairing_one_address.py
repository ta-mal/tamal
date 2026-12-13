"""#598 and #599: what one caller can do to the pairing routes after #594's share.

- **One address, one request at a time** (#598). The wait for wrong codes is checked in the
  database, after the share is taken, so one address sending back to back could hold every
  pairing connection. A second request from an address (IPv6 per /48 since #603, so a /64 too)
  whose first one still runs gets `429` with `Retry-After` before the share, and the other
  connections stay free for other addresses.
- **Repeats of one pairing keep one token** (#599). The same code, `device_id` and retry secret
  pair again until the code expires, each time with a new token; only the device's newest is
  kept as known, so repeats never push other tablets off the list.
- **The re-count after a first pairing is inside the cap** (#599). It takes one of the POS
  connections, or none when every one is in use (the hourly job re-counts).

The rig is #594's (`test_pairing_flood`): the real `pos_connection` and slots, with a stand-in
for `psycopg.connect` that waits until the test lets it go.
"""

import secrets
import threading
import time
from typing import Any
from uuid import UUID, uuid4

import pytest
from test_pairing_flood import CAP, LOOKUP, PAIR, WAIT_S, Rig, _client, _finish, pairing, rig

from mermia_api.pos import sales_approvals, sales_rules
from mermia_api.v1 import pairing_slots, pos_device, pos_strangers
from mermia_api.v1.pos_device import new_device_token, new_pairing_token, token_hash

__all__ = ["rig"]  # the fixture, used by name


def _burst(rig: Rig, addresses: list[str], path: str) -> tuple[list[threading.Thread], list[int]]:
    """One request from each of `addresses` at once: returns once each holds a connection or
    has its answer."""
    answers: list[int] = []
    start = rig.inside

    def one(address: str) -> None:
        answers.append(pairing(address, path).status_code)

    threads = [threading.Thread(target=one, args=(a,), daemon=True) for a in addresses]
    for t in threads:
        t.start()
    deadline = time.monotonic() + WAIT_S
    while rig.inside - start + len(answers) < len(addresses) and time.monotonic() < deadline:
        time.sleep(0.01)
    assert rig.inside - start + len(answers) == len(addresses), (rig.inside, answers)
    return threads, answers


@pytest.mark.parametrize("path", [LOOKUP, PAIR])
def test_one_address_sending_back_to_back_leaves_the_share_to_others(rig: Rig, path: str) -> None:
    threads, answers = _burst(rig, ["198.51.100.7"] * CAP, path)
    assert rig.inside == 1, "one request per address holds a pairing connection"
    assert sorted(answers) == [429] * (CAP - 1)

    refused = pairing("198.51.100.7", path)
    assert refused.status_code == 429, refused.text
    assert refused.headers["Retry-After"] == str(pos_device.RETRY_AFTER)
    assert refused.json()["error"]["code"] == "rate_limited"

    others, _ = _burst(rig, ["192.0.2.1"], path)  # another restaurant pairs meanwhile
    assert rig.inside == 2, "a pairing connection was free for another address"
    _finish(rig, threads + others)
    assert pairing("198.51.100.7", path).status_code == 404, "the address may pair again"
    assert pairing_slots.addresses_in_flight() == 0


def test_an_ipv6_address_counts_per_64(rig: Rig) -> None:
    threads, answers = _burst(rig, ["2001:db8:1:2::1", "2001:db8:1:2::ffff"], LOOKUP)
    assert rig.inside == 1
    assert answers == [429]
    _finish(rig, threads)


def test_an_address_turned_away_by_the_full_share_is_not_held(rig: Rig) -> None:
    kept = pairing_slots.pairing_connections(CAP)
    threads, _ = _burst(rig, [f"192.0.2.{n}" for n in range(kept)], LOOKUP)
    assert pairing("198.51.100.7").status_code == 503
    assert pairing_slots.addresses_in_flight() == kept
    _finish(rig, threads)
    assert pairing("198.51.100.7").status_code == 404


def _pair_again(code: str, device_id: UUID, retry_secret: str) -> Any:
    body = {
        "code": code,
        "device_id": str(device_id),
        "platform": "android",
        "app_version": "1.0.0",
        "retry_secret": retry_secret,
    }
    return _client("192.0.2.50").post(PAIR, json=body)


def test_repeats_of_one_pairing_keep_only_the_newest_token(rig: Rig) -> None:
    rig.gate.set()
    rig.outcome = "paired"
    code, device, retry = new_pairing_token(), uuid4(), secrets.token_urlsafe(32)
    tokens = []
    for _ in range(3):
        answer = _pair_again(code, device, retry)
        assert answer.status_code == 201, answer.text
        tokens.append(answer.json()["device_token"])
    assert pos_strangers.minted() == 1
    assert pos_strangers.knows(token_hash(tokens[-1]))
    assert not pos_strangers.knows(token_hash(tokens[0]))


def test_repeats_never_push_another_tablets_token_off_the_list() -> None:
    pos_strangers.reset()
    tablet = new_device_token()
    pos_device.paired(tablet, uuid4())
    repeated = uuid4()
    for _ in range(pos_strangers.MINTED_KEPT + 10):
        pos_device.paired(new_device_token(), repeated)
    assert pos_strangers.knows(token_hash(tablet))
    assert pos_strangers.minted() == 2
    pos_strangers.reset()


def test_the_list_stays_bounded_and_forgets_evicted_devices() -> None:
    pos_strangers.reset()
    first = uuid4()
    pos_device.paired(new_device_token(), first)
    for _ in range(pos_strangers.MINTED_KEPT):
        pos_device.paired(new_device_token(), uuid4())
    assert pos_strangers.minted() == pos_strangers.MINTED_KEPT
    again = new_device_token()
    pos_device.paired(again, first)  # its first token was pushed out: nothing else is dropped
    assert pos_strangers.minted() == pos_strangers.MINTED_KEPT
    assert pos_strangers.knows(token_hash(again))
    pos_strangers.reset()


class _Cutover:
    def __init__(self) -> None:
        self.free: list[int] = []

        self.share_free: list[int] = []

    def __call__(self, url: str, tenant_id: UUID, location_id: UUID) -> None:
        self.free.append(_free(pos_device.connection_slots()))
        self.share_free.append(_free(pairing_slots.pairing_slots()))


def _free(slots: threading.BoundedSemaphore) -> int:
    free = 0
    while slots.acquire(blocking=False):
        free += 1
    for _ in range(free):
        slots.release()
    return free


@pytest.fixture
def cutover(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> _Cutover:
    ran = _Cutover()
    monkeypatch.setattr(sales_rules, "start_on_pairing", lambda *_: object())
    monkeypatch.setattr(sales_approvals, "finish_cutover_after", ran)
    monkeypatch.setattr(pairing_slots, "db_url", lambda: "postgresql://stand-in", raising=False)
    rig.gate.set()
    rig.outcome = "paired"
    return ran


def test_the_recount_after_a_first_pairing_takes_a_pairing_connection(cutover: _Cutover) -> None:
    assert pairing("192.0.2.60", PAIR).status_code == 201
    assert cutover.free == [CAP - 1], "it held one of the POS connections while it ran"
    kept = pairing_slots.pairing_connections(CAP)
    assert cutover.share_free == [kept - 1], "from the pairing share: tablets keep theirs"


@pytest.mark.parametrize("held", ["cap", "share"])
def test_the_recount_is_left_to_the_hourly_job_when_no_connection_is_free(
    cutover: _Cutover, caplog: pytest.LogCaptureFixture, held: str
) -> None:
    slots = pos_device.connection_slots() if held == "cap" else pairing_slots.pairing_slots()
    taken = _free(slots)
    for _ in range(taken):  # tablets, or pairings, hold every one when the task starts
        assert slots.acquire(blocking=False)
    try:
        pairing_slots.recount_after_pairing(uuid4(), uuid4())
    finally:
        for _ in range(taken):
            slots.release()
    assert cutover.free == [], "it opened nothing outside the cap or the share"
    assert "pairing.recount_left_to_the_hourly_job" in caplog.text
    assert _free(pos_device.connection_slots()) == CAP, "every one given back"
    assert _free(pairing_slots.pairing_slots()) == pairing_slots.pairing_connections(CAP)
