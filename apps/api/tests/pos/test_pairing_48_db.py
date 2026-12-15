"""#843 (follow-up of #319): wrong pairing codes are counted per IPv6 /48, not per /64. A typed
code is 40 bits and the limit on wrong codes (five, then 429 even for a right code) is all that
stands between a guess and a pairing; one site holds 65,536 /64s and could rotate through them.
IPv4 stays per address. A wrong code and a right one that is held back answer as before (the
reply never says whether a code exists)."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from pairing_rig import Pairing, pairing, sha256
from route_rig import SECRETS

from mermia_api.v1.pos_strangers import address_key

pytestmark = pytest.mark.db

SITE = "2001:db8:1"  # one /48
OTHER_SITE = "2001:db8:2"
UNKNOWN = "tamal_pair_" + "u" * 43


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig
        for key in ("2001:db8:1::/48", "2001:db8:2::/48", "2001:db8:2::/64", "192.0.2.7"):
            rig.admin.execute(
                "delete from public.device_pairing_failure where address = %s",
                (SECRETS.pairing_address(key),),
            )
        for n in range(60):  # each /64 of the rotation counts on its own (#949)
            rig.admin.execute(
                "delete from public.device_pairing_failure where address = %s",
                (SECRETS.pairing_address(address_key(f"{SITE}:{n}::1")),),
            )


def from_address(qr: Pairing, host: str) -> TestClient:
    """The same app, called from `host` (what uvicorn reports, no proxy headers)."""
    return TestClient(qr.api.app, client=(host, 50000))


def test_five_wrong_codes_from_different_64s_of_one_48_hold_the_48_back(qr: Pairing) -> None:
    right = qr.code()
    for n in range(50):  # #949: fifty wrong codes of one /48, one from each of its /64s
        wrong = from_address(qr, f"{SITE}:{n}::1").post(
            "/v1/devices/pairing-codes/lookup", json={"code": UNKNOWN}
        )
        assert wrong.status_code == 404, wrong.text
    # a fresh /64 of the same /48, with the right code: held back like the fifty before it
    held = from_address(qr, f"{SITE}:59::99").post(
        "/v1/devices/pairing-codes/lookup", json={"code": right}
    )
    assert held.status_code == 429, held.text
    assert 1 <= int(held.headers["Retry-After"]) <= 600
    assert (
        qr.one(
            "select used_at from public.device_pairing_code where code_hash = %s", (sha256(right),)
        )
        is None
    )


def test_a_different_48_does_not_share_the_limit(qr: Pairing) -> None:
    right = qr.code()
    for n in range(50):
        from_address(qr, f"{SITE}:{n}::1").post(
            "/v1/devices/pairing-codes/lookup", json={"code": UNKNOWN}
        )
    elsewhere = from_address(qr, f"{OTHER_SITE}:0::1").post(
        "/v1/devices/pairing-codes/lookup", json={"code": right}
    )
    assert elsewhere.status_code == 200, elsewhere.text


def test_an_ipv4_address_still_counts_on_its_own(qr: Pairing) -> None:
    right = qr.code()
    for _ in range(5):
        from_address(qr, "192.0.2.7").post(
            "/v1/devices/pairing-codes/lookup", json={"code": UNKNOWN}
        )
    assert (
        from_address(qr, "192.0.2.7")
        .post("/v1/devices/pairing-codes/lookup", json={"code": right})
        .status_code
        == 429
    )
    assert (
        from_address(qr, "192.0.2.8")
        .post("/v1/devices/pairing-codes/lookup", json={"code": right})
        .status_code
        == 200
    )
