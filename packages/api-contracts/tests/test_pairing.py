"""Pairing by QR (contract v0.5, section 5.8): the token's one shape, and what the QR says."""

import datetime as dt
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import API_VERSION
from tamal_contracts.common import ErrorCode
from tamal_contracts.identity import (
    PAIRING_CODE_PREFIX,
    PAIRING_QR_PREFIX,
    PairingCode,
    PairingCodeCreate,
    PairingCodeLookup,
    PairRequest,
)

T0 = dt.datetime(2026, 12, 8, 12, tzinfo=dt.UTC)
LOC = UUID(int=1)
TOKEN = PAIRING_CODE_PREFIX + "A" * 42 + "w"  # 32 random bytes, as base64url without padding
NOT_TOKENS = [
    "482913",  # the six digits of v0.4
    PAIRING_CODE_PREFIX + "A" * 42,  # one character short
    PAIRING_CODE_PREFIX + "A" * 44,  # one too many
    PAIRING_CODE_PREFIX + "A" * 42 + "=",  # padded
    PAIRING_CODE_PREFIX + "A" * 42 + "+",  # base64, not base64url
    "tamal_device_" + "A" * 43,  # a device token is not a pairing token
    " " + TOKEN,
    TOKEN + "\n",
    PAIRING_QR_PREFIX + TOKEN,  # the whole QR text, not the token in it
]


def _pair(code: str, **extra: object) -> PairRequest:
    return PairRequest.model_validate(
        {
            "code": code,
            "device_id": str(UUID(int=2)),
            "platform": "android",
            "app_version": "0.5.0",
            **extra,
        }
    )


def test_pairing_by_qr_is_in_the_contract_since_v0_5() -> None:
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 5, 0)


def test_a_pairing_token_has_one_shape() -> None:
    assert PAIRING_CODE_PREFIX == "tamal_pair_"
    assert PairingCodeLookup(code=TOKEN).code == TOKEN
    assert _pair(TOKEN).code == TOKEN
    for bad in NOT_TOKENS:
        with pytest.raises(ValidationError):
            PairingCodeLookup(code=bad)
        with pytest.raises(ValidationError):
            _pair(bad)


def test_the_qr_carries_the_token_and_nothing_else() -> None:
    """No server address and no location in the QR: the app keeps its own API address, and
    the server finds the location from the token."""
    assert PAIRING_QR_PREFIX == "https://tamal.app/p#"
    made = PairingCode(
        code=TOKEN, qr_text=PAIRING_QR_PREFIX + TOKEN, location_id=LOC, expires_at=T0
    )
    assert made.qr_text.removeprefix(PAIRING_QR_PREFIX) == made.code
    for qr in (
        TOKEN,  # the bare token
        "https://evil.example/p#" + TOKEN,  # another server
        "http://tamal.app/p#" + TOKEN,
        PAIRING_QR_PREFIX + PAIRING_CODE_PREFIX + "B" * 43,  # another token than `code`
    ):
        with pytest.raises(ValidationError):
            PairingCode(code=TOKEN, qr_text=qr, location_id=LOC, expires_at=T0)
    six = "482913"
    with pytest.raises(ValidationError):
        PairingCode(code=six, qr_text=PAIRING_QR_PREFIX + six, location_id=LOC, expires_at=T0)


def test_the_manager_names_the_device_when_making_the_qr() -> None:
    made = PairingCodeCreate(location_id=LOC, device_name="Caja 2")
    assert made.device_name == "Caja 2"
    for bad in ({"location_id": str(LOC)}, {"location_id": str(LOC), "device_name": ""}):
        with pytest.raises(ValidationError):
            PairingCodeCreate.model_validate(bad)
    with pytest.raises(ValidationError):
        PairingCodeCreate(location_id=LOC, device_name="x" * 121)


def test_the_tablet_types_nothing_so_its_name_is_optional() -> None:
    assert _pair(TOKEN).name is None
    assert _pair(TOKEN, name="Caja vieja").name == "Caja vieja"  # accepted, and ignored


def test_a_device_id_of_another_place_has_its_own_error() -> None:
    assert ErrorCode("device_id_taken") is ErrorCode.device_id_taken
