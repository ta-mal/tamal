"""#949 (follow-up of #843): wrong pairing codes are counted per caller (an IPv6 /64, an IPv4
address: five in ten minutes) and, inside it, per site (an IPv6 /48: fifty in ten minutes). A
neighbour of the same /48 can no longer lock a restaurant out of pairing with five wrong codes,
a pairing forgives only its own caller's budget (never the site's count), and rotating through
the /64s of one /48 is still stopped at the site's ceiling. The reply never says whether a code
exists."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pairing_rig import RETRY_SECRET, Pairing, pairing, sha256
from route_rig import SECRETS

from mermia_api.v1.pairing_slots import network_key
from mermia_api.v1.pos_strangers import address_key

pytestmark = pytest.mark.db

SITE = "2001:db8:949"  # one /48
UNKNOWN = "tamal_pair_" + "u" * 43
CEILING = 50  # wrong codes of one /48 in the window


def host(n: int) -> str:
    """An address in the n-th /64 of the site."""
    return f"{SITE}:{n}::1"


def keys() -> list[str]:
    """What the database keeps of every caller these tests use (the app's own keying)."""
    out = [SECRETS.pairing_address(address_key(host(n))) for n in range(100)]
    out += [SECRETS.pairing_address(network_key(host(0))), SECRETS.pairing_address("192.0.2.49")]
    return out


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        rig.admin.execute(
            "delete from public.device_pairing_failure where address = any(%s)", (keys(),)
        )
        yield rig
        rig.admin.execute(
            "delete from public.device_pairing_failure where address = any(%s)", (keys(),)
        )


def at(qr: Pairing, address: str) -> TestClient:
    return TestClient(qr.api.app, client=(address, 50000))


def wrong(qr: Pairing, address: str) -> int:
    return (
        at(qr, address).post("/v1/devices/pairing-codes/lookup", json={"code": UNKNOWN}).status_code
    )


def pair(qr: Pairing, address: str, code: str) -> int:
    from uuid import uuid4

    device = uuid4()
    qr.devices.append(device)
    body = {
        "code": code,
        "device_id": str(device),
        "platform": "android",
        "app_version": "1.0.0",
        "retry_secret": RETRY_SECRET,
    }
    return at(qr, address).post("/v1/devices/pair", json=body).status_code


def used(qr: Pairing, code: str) -> object:
    return qr.one(
        "select used_at from public.device_pairing_code where code_hash = %s", (sha256(code),)
    )


def test_a_neighbour_in_the_same_48_cannot_lock_a_restaurant_out(qr: Pairing) -> None:
    right = qr.code()
    for _ in range(5):
        assert wrong(qr, host(0)) == 404
    assert wrong(qr, host(0)) == 429  # the neighbour itself is held back
    # the restaurant, in another /64 of the same /48, still pairs
    assert pair(qr, host(1), right) == 201
    assert used(qr, right) is not None


def test_a_pairing_does_not_clear_the_count_of_the_48(qr: Pairing) -> None:
    """Four wrong codes, then a pairing of one's own code, again and again, from one new /64 each
    time: the site's wrong codes still add up to its ceiling."""
    answered = 0
    held = False
    for n in range(20):
        for _ in range(4):
            status = wrong(qr, host(n))
            if status == 429:
                held = True
                break
            assert status == 404
            answered += 1
        if held:
            break
        status = pair(qr, host(n), qr.code())
        if status == 429:
            held = True
            break
        assert status == 201
    assert held, "no limit stopped 80 wrong codes of one /48"
    assert answered <= CEILING


def test_a_pairing_clears_only_the_budget_of_its_own_64(qr: Pairing) -> None:
    for _ in range(4):
        assert wrong(qr, host(0)) == 404
    assert pair(qr, host(0), qr.code()) == 201
    for _ in range(5):  # a fresh budget of five for this /64 (the site's count is far below 50)
        assert wrong(qr, host(0)) == 404
    assert wrong(qr, host(0)) == 429


def test_an_ipv4_pairing_does_not_give_the_address_a_fresh_budget(qr: Pairing) -> None:
    """With no site above it, an address's own five are all it has: a pairing of one's own code
    in between cannot make it more than five."""
    for _ in range(4):
        assert wrong(qr, "192.0.2.49") == 404
    assert pair(qr, "192.0.2.49", qr.code()) == 201
    assert wrong(qr, "192.0.2.49") == 404  # the fifth
    assert wrong(qr, "192.0.2.49") == 429


def test_rotating_through_the_64s_of_one_48_is_stopped_at_the_ceiling(qr: Pairing) -> None:
    right = qr.code()
    answered = 0
    for n in range(80):  # one wrong code from each of 80 /64s
        if wrong(qr, host(n)) == 404:
            answered += 1
    assert answered <= CEILING
    held = at(qr, host(99)).post("/v1/devices/pairing-codes/lookup", json={"code": right})
    assert held.status_code == 429, held.text
    assert 1 <= int(held.headers["Retry-After"]) <= 600
    assert pair(qr, host(98), right) == 429
    assert used(qr, right) is None
    # the reply to a held right code and to a held wrong one is the same
    other = at(qr, host(97)).post("/v1/devices/pairing-codes/lookup", json={"code": UNKNOWN})
    assert other.status_code == 429
    for field in ("code", "message", "message_es"):
        assert other.json()["error"][field] == held.json()["error"][field]
