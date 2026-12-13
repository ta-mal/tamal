"""TM-141: the real pairing routes answer the contract's examples as the mock does (contract 03
section 5.8): the same status, error code and words (English and Spanish) for a wrong, an
expired and a used code, a device id of another place, the wait after five unknown codes and a
malformed code; and the same fields for a look and a pairing.

The mock's fixed demo tokens stand for each case there; here a code is made in the database for
each. A token is random, so values differ: only the shape of a success is compared.
"""

from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pairing_rig import CENTRO, OWNER, POLANCO, RETRY_SECRET, Pairing, pairing, sha256

from tamal_mock_api import demo as mock_demo
from tamal_mock_api import devices as mock_devices
from tamal_mock_api.app import app as mock_app

pytestmark = pytest.mark.db

UNKNOWN = "tamal_pair_" + "u" * 43


@pytest.fixture
def real(db_url: str) -> Iterator[Pairing]:
    with pairing(db_url) as rig:
        yield rig


@pytest.fixture
def mock() -> Iterator[TestClient]:
    mock_devices.DEVICES.failures.clear()
    yield TestClient(mock_app)  # no lifespan: the mock's development check is for servers
    mock_devices.DEVICES.failures.clear()


def pair_body(code: str, device: str | None = None) -> dict[str, Any]:
    return {
        "code": code,
        "device_id": device or str(uuid4()),
        "platform": "android",
        "app_version": "1.0.0",
        "retry_secret": RETRY_SECRET,
    }


def said(answer: Any) -> tuple[Any, ...]:
    """What an error answer says, as the app reads it."""
    error = answer.json()["error"]
    return (
        answer.status_code,
        error["code"],
        error["message"],
        error["message_es"],
        "Retry-After" in answer.headers,
    )


def shape(value: Any) -> Any:
    """The fields of an answer, recursively, without their values."""
    if isinstance(value, dict):
        return {k: shape(v) for k, v in value.items()}
    return type(value).__name__


def both(
    real: Pairing, mock: TestClient, path: str, real_body: Any, mock_body: Any
) -> tuple[Any, Any]:
    return real.api.post(path, json=real_body), mock.post(path, json=mock_body)


PAIR = "/v1/devices/pair"
LOOKUP = "/v1/devices/pairing-codes/lookup"


def test_a_look_and_a_pairing_have_the_mock_fields(real: Pairing, mock: TestClient) -> None:
    code = real.code()
    mine, theirs = both(real, mock, LOOKUP, {"code": code}, {"code": mock_devices.ALWAYS_PAIRS})
    assert (mine.status_code, shape(mine.json())) == (theirs.status_code, shape(theirs.json()))
    mine = real.pair(code)
    theirs = mock.post(PAIR, json=pair_body(mock_devices.ALWAYS_PAIRS))
    assert mine.status_code == theirs.status_code == 201, mine.text
    assert shape(mine.json()) == shape(theirs.json())


@pytest.mark.parametrize("path", [PAIR, LOOKUP])
def test_the_refusals_say_what_the_mock_says(real: Pairing, mock: TestClient, path: str) -> None:
    def body(code: str) -> dict[str, Any]:
        return pair_body(code) if path == PAIR else {"code": code}

    cases = {
        "unknown": (UNKNOWN, UNKNOWN),
        "expired": (real.code(minutes=-1), mock_devices.ALWAYS_EXPIRED),
        "malformed": ("123456", "123456"),
    }
    used = real.code()
    assert real.pair(used).status_code == 201
    cases["used"] = (used, mock_devices.ALWAYS_USED)
    for case, (mine, theirs) in cases.items():
        answers = both(real, mock, path, body(mine), body(theirs))
        assert said(answers[0]) == said(answers[1]), case


def test_a_device_id_of_another_place_says_what_the_mock_says(
    real: Pairing, mock: TestClient
) -> None:
    device = uuid4()
    assert real.pair(real.code(CENTRO), device).status_code == 201
    mine = real.pair(real.code(POLANCO), device)
    theirs = mock.post(PAIR, json=pair_body(mock_devices.ALWAYS_TAKEN))
    assert said(mine) == said(theirs)


def test_a_still_paired_device_and_a_repeat_without_the_secret_say_what_the_mock_says(
    real: Pairing, mock: TestClient
) -> None:
    """#321: a new QR naming a device that is still paired here is `device_id_taken`, and a
    repeat with another retry secret is `pairing_code_used`, in both."""
    device = uuid4()
    used = real.code()
    assert real.pair(used, device).status_code == 201
    create = "/v1/devices/pairing-codes"
    made = mock.post(create, json={"location_id": str(mock_demo.LOC), "device_name": "Caja"})
    theirs_code = made.json()["code"]
    assert mock.post(PAIR, json=pair_body(theirs_code, str(device))).status_code == 201
    fresh = mock.post(create, json={"location_id": str(mock_demo.LOC), "device_name": "Otra"})
    mine = real.pair(real.code(), device)
    theirs = mock.post(PAIR, json=pair_body(fresh.json()["code"], str(device)))
    assert said(mine) == said(theirs)
    assert said(mine)[:2] == (409, "device_id_taken")
    other_secret = {"retry_secret": "x" * 43}
    mine = real.pair(used, device, **other_secret)
    theirs = mock.post(PAIR, json={**pair_body(theirs_code, str(device)), **other_secret})
    assert said(mine) == said(theirs)
    assert said(mine)[:2] == (409, "pairing_code_used")


def test_blank_text_is_422_as_in_the_mock(real: Pairing, mock: TestClient) -> None:
    """Contract 03 section 5.5: a blank name or version passes the model and the database
    refuses it, so the endpoint answers `422`, never `500` (and never pairs, as the mock did)."""

    def told(answer: Any) -> tuple[Any, ...]:
        return (*said(answer), [d["field"] for d in answer.json()["error"]["details"]])

    create = "/v1/devices/pairing-codes"
    mine = real.api.post(
        create, json={"location_id": str(CENTRO), "device_name": " "}, headers=real.bearer(OWNER)
    )
    theirs = mock.post(create, json={"location_id": str(mock_demo.LOC), "device_name": " "})
    assert told(mine) == told(theirs)
    assert (mine.status_code, told(mine)[-1]) == (422, ["device_name"])
    for version in ("", " "):
        mine, theirs = both(
            real,
            mock,
            PAIR,
            {**pair_body(real.code()), "app_version": version},
            {**pair_body(mock_devices.ALWAYS_PAIRS), "app_version": version},
        )
        assert told(mine) == told(theirs), repr(version)
        assert (mine.status_code, told(mine)[-1]) == (422, ["app_version"])


def test_the_wait_after_five_unknown_codes_says_what_the_mock_says(
    real: Pairing, mock: TestClient
) -> None:
    for _ in range(5):
        assert both(real, mock, LOOKUP, {"code": UNKNOWN}, {"code": UNKNOWN})[0].status_code == 404
    right = real.code()
    mine, theirs = both(real, mock, PAIR, pair_body(right), pair_body(mock_devices.ALWAYS_PAIRS))
    assert said(mine) == said(theirs)
    assert (
        real.one(
            "select used_at from public.device_pairing_code where code_hash = %s", (sha256(right),)
        )
        is None
    )
