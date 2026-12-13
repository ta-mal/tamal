"""#653 (proposed, contract v0.31.0): the manager's phone knows which tablet its QR made.

`PairingCode.id` names the QR; `Device.pairing_code_id` names the QR a device was paired with, so
the app matches the two by id and no longer by name and place. Neither is secret: the token is
`code`, and an id lets nobody pair.
"""

import datetime as dt
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts.identity import (
    PAIRING_CODE_PREFIX,
    PAIRING_QR_PREFIX,
    Device,
    DevicePlatform,
    PairingCode,
)

T0 = dt.datetime(2026, 12, 13, 12, tzinfo=dt.UTC)
TOKEN = PAIRING_CODE_PREFIX + "A" * 42 + "w"
QR = UUID(int=7)


def _code(**extra: object) -> dict[str, object]:
    return {
        "code": TOKEN,
        "qr_text": PAIRING_QR_PREFIX + TOKEN,
        "location_id": UUID(int=1),
        "expires_at": T0,
        **extra,
    }


def _device(**extra: object) -> dict[str, object]:
    return {
        "id": UUID(int=2),
        "name": "Caja 1",
        "location_id": UUID(int=1),
        "platform": DevicePlatform.android,
        "app_version": "1.0.0",
        "folio_prefix": "A",
        "paired_at": T0,
        "paired_by": UUID(int=3),
        **extra,
    }


def test_a_pairing_qr_has_an_id() -> None:
    assert PairingCode.model_validate(_code(id=QR)).id == QR
    with pytest.raises(ValidationError):
        PairingCode.model_validate(_code())  # no id: the phone could not match its tablet


def test_a_device_says_which_qr_paired_it_or_nothing_for_an_old_one() -> None:
    assert Device.model_validate(_device(pairing_code_id=QR)).pairing_code_id == QR
    assert Device.model_validate(_device()).pairing_code_id is None  # paired before v0.31
    assert Device.model_validate(_device(pairing_code_id=None)).pairing_code_id is None
