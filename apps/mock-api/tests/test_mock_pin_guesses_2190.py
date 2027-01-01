"""#2190 ("pin-aviso", proposed, recommended default; waiter loop r138): the server limits wrong PIN
proofs, so a device cannot be used to guess a person's PIN faster than the tablet's own lock lets
it. Five wrong proofs for one person from one device in ten minutes make that device wait (`429`
`rate_limited` with `Retry-After`), a right proof included, and 15 in all make every device wait;
other people are not touched, and right proofs never count."""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import DEVICES

client = TestClient(app)


@pytest.fixture(autouse=True)
def _forget_wrong_proofs() -> Iterator[None]:
    """The count is per person over all devices: leave none behind for other tests."""
    DEVICES.wrong_proofs.clear()
    yield
    DEVICES.wrong_proofs.clear()


LOC = str(demo.LOC)
MANAGER = {"Authorization": "Bearer mock-manager"}


class Tablet:
    """A tablet of its own, paired in a scope of its own."""

    def __init__(self) -> None:
        scope = {"x-mock-scope": f"pin-guesses-{uuid4()}"}
        made = client.post(
            "/v1/devices/pairing-codes",
            json={"location_id": LOC, "device_name": "Mesas"},
            headers=MANAGER | scope,
        )
        assert made.status_code == 201, made.text
        paired = client.post(
            "/v1/devices/pair",
            json={
                "code": made.json()["code"],
                "device_id": str(uuid4()),
                "platform": "web",
                "app_version": "0.1.0",
                "retry_secret": "r" * 42 + "w",
            },
            headers=scope,
        )
        assert paired.status_code == 201, paired.text
        self.pairing = i.PairResponse.model_validate(paired.json())
        self.headers = {"Authorization": f"Bearer {self.pairing.device_token}"} | scope

    def start(self, who: UUID, *, right: bool) -> Any:  # the test client's answer
        snap = client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=self.headers)
        verifier = next(s["pin"] for s in snap.json()["staff"] if s["id"] == str(who))
        key = pin.check_pin(
            i.PinVerifier.model_validate(verifier),
            pin.unb64(self.pairing.verifier_key_b64),
            demo.PINS[who],
        )
        assert key is not None
        session_id, when = uuid4(), dt.datetime.now(dt.UTC)
        device = self.pairing.device.id
        proof = pin.prove(
            key if right else b"x" * len(key), pin.session_message(session_id, who, device, when)
        )
        session = p.PinSession(
            id=session_id, staff_id=who, device_id=device, started_at=when, proof=proof
        )
        return client.post(
            "/v1/pos/sessions", json=session.model_dump(mode="json"), headers=self.headers
        )


def test_five_wrong_proofs_make_the_device_wait_even_for_the_right_one() -> None:
    tablet = Tablet()
    for _ in range(5):
        assert tablet.start(demo.MARISOL, right=False).status_code == 401
    limited = tablet.start(demo.MARISOL, right=True)
    assert limited.status_code == 429, limited.text
    assert limited.json()["error"]["code"] == "rate_limited"
    assert int(limited.headers["Retry-After"]) >= 1


def test_the_limit_is_for_that_person_on_that_device_only() -> None:
    tablet, other = Tablet(), Tablet()
    for _ in range(5):
        tablet.start(demo.MARISOL, right=False)
    assert tablet.start(demo.ANA, right=True).status_code == 201
    assert other.start(demo.MARISOL, right=True).status_code == 201


def test_more_tablets_give_no_more_guesses_at_one_person() -> None:
    for _ in range(3):  # three tablets, five wrong proofs each: 15 for Marisol in all
        tablet = Tablet()
        for _ in range(5):
            tablet.start(demo.MARISOL, right=False)
    assert Tablet().start(demo.MARISOL, right=True).status_code == 429


def test_right_proofs_never_count() -> None:
    tablet = Tablet()
    for _ in range(8):
        assert tablet.start(demo.MARISOL, right=True).status_code == 201
