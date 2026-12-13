"""#678 (proposed): a code pairs again only the device it is still the code of.

A tablet paired with a first code, un-paired, and paired again with a second code is the second
code's tablet now. Repeating the first pairing (its code and retry secret, within the code's 5
minutes) is `409 pairing_code_used`, like any other spent code: it must not swap the token the
second pairing gave. A repeat of the second pairing (its answer was lost) still pairs.
"""

from collections.abc import Iterator
from uuid import uuid4

import pytest
from pairing_rig import CENTRO, OWNER, RETRY_SECRET, Pairing, pairing
from route_rig import auth

from tamal_contracts.identity import PairResponse

pytestmark = pytest.mark.db

SECOND_SECRET = "s" * 42 + "w"
"""The retry secret of the second pairing: a new code means a new secret (contract 5.8)."""


@pytest.fixture
def qr(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig


def snapshot_status(qr: Pairing, token: str) -> int:
    answer = qr.api.get(
        "/v1/pos/snapshot", params={"location_id": str(CENTRO)}, headers=auth(token)
    )
    return int(answer.status_code)


def test_the_first_code_cannot_swap_the_token_of_a_tablet_paired_again(qr: Pairing) -> None:
    device = uuid4()
    first = qr.code()
    assert qr.pair(first, device).status_code == 201
    assert qr.api.delete(f"/v1/devices/{device}", headers=qr.bearer(OWNER)).status_code == 204
    second = qr.code()
    again = qr.pair(second, device, retry_secret=SECOND_SECRET)
    assert again.status_code == 201, again.text
    current = PairResponse.model_validate(again.json()).device_token
    stored = qr.one("select token_hash from public.pos_device where id = %s", (device,))

    replay = qr.pair(first, device, retry_secret=RETRY_SECRET)

    assert replay.status_code == 409, replay.text
    assert replay.json()["error"]["code"] == "pairing_code_used"
    assert qr.one("select token_hash from public.pos_device where id = %s", (device,)) == stored
    assert snapshot_status(qr, current) == 200, "the tablet's current token keeps working"


def test_the_code_it_was_paired_again_with_still_repeats(qr: Pairing) -> None:
    device = uuid4()
    assert qr.pair(qr.code(), device).status_code == 201
    assert qr.api.delete(f"/v1/devices/{device}", headers=qr.bearer(OWNER)).status_code == 204
    second = qr.code()
    assert qr.pair(second, device, retry_secret=SECOND_SECRET).status_code == 201
    lost = qr.pair(second, device, retry_secret=SECOND_SECRET)
    assert lost.status_code == 201, lost.text
    token = PairResponse.model_validate(lost.json()).device_token
    assert snapshot_status(qr, token) == 200
