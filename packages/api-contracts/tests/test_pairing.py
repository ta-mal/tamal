"""Pairing by QR (contract v0.5, section 5.8): the token's one shape, and what the QR says.
Since v0.7: the retry secret, and the bounded pairing strings."""

import datetime as dt
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import API_VERSION
from tamal_contracts.common import ErrorCode
from tamal_contracts.identity import (
    PAIRING_CODE_PREFIX,
    PAIRING_QR_PREFIX,
    PAIRING_TYPED_ALPHABET,
    DeviceUpdate,
    PairingCode,
    PairingCodeCreate,
    PairingCodeLookup,
    PairingWay,
    PairRequest,
)
from tamal_contracts.pos import ShiftReport, ShiftResolution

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


SECRET = "s" * 42 + "w"  # 32 random bytes, as base64url without padding


def _pair(code: str, **extra: object) -> PairRequest:
    return PairRequest.model_validate(
        {
            "code": code,
            "device_id": str(UUID(int=2)),
            "platform": "android",
            "app_version": "0.5.0",
            "retry_secret": SECRET,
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
        id=LOC, code=TOKEN, qr_text=PAIRING_QR_PREFIX + TOKEN, location_id=LOC, expires_at=T0
    )
    assert (made.qr_text or "").removeprefix(PAIRING_QR_PREFIX) == made.code
    for qr in (
        TOKEN,  # the bare token
        "https://evil.example/p#" + TOKEN,  # another server
        "http://tamal.app/p#" + TOKEN,
        PAIRING_QR_PREFIX + PAIRING_CODE_PREFIX + "B" * 43,  # another token than `code`
    ):
        with pytest.raises(ValidationError):
            PairingCode(id=LOC, code=TOKEN, qr_text=qr, location_id=LOC, expires_at=T0)
    six = "482913"
    with pytest.raises(ValidationError):
        PairingCode(
            id=LOC, code=six, qr_text=PAIRING_QR_PREFIX + six, location_id=LOC, expires_at=T0
        )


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


def test_the_contract_is_v0_7_or_later() -> None:
    """v0.7 (#321, #323): a repeated pairing carries the device's retry secret, and the
    pairing models refuse what the server refuses."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 7, 0)


def test_the_contract_is_v0_8() -> None:
    """v0.8 (#293): another opening or close of a stored shift raises `sync_conflict`."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 8, 0)


def test_the_contract_is_v0_8_1() -> None:
    """v0.8.1 (#362, #363): the standing recount is `Shift.recount`, and a recount by another
    person than the one who made it holds the shift."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 8, 1)


def test_the_contract_is_v0_9() -> None:
    """v0.9 (#358, #359): a sale counts in one shift, the report lists stray payments, and the
    order list filters by table."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 9, 0)


def test_the_contract_is_v0_10() -> None:
    """v0.10 (#377 to #380): a sale is decided when its order first ends, a closed shift lists
    what changed after its close, and a snapshot carries the shifts its payments name."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 10, 2)


def test_the_contract_is_v0_11() -> None:
    """v0.11 (#394, #395): a location's start date says which days are still being re-counted,
    and `too_many_orders` is deprecated."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 11, 0)


def test_the_contract_is_v0_13() -> None:
    """v0.13 (#417): a shift's resolution names who wrote its kept reason (`reason_by`); v0.12
    (#384, #368) capped a shift report's lists and let a person keep the values that stand."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 13, 1)
    resolution = {"at": "2026-12-08T10:00:00Z", "by": str(UUID(int=1)), "opening_float": 1,
                  "counted_cash": None}  # fmt: skip
    assert ShiftResolution.model_validate(resolution).reason_by is None
    typed = {**resolution, "reason": "Faltaba un billete", "reason_by": str(UUID(int=2))}
    assert ShiftResolution.model_validate(typed).reason_by == UUID(int=2)


def test_the_contract_is_v0_14() -> None:
    """v0.14 (#408): a snapshot's `payment_shifts` also holds the closed shift that is the
    drawer of a late payment (text and server rule; no field changed)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 14, 0)


def test_the_contract_is_v0_15() -> None:
    """v0.15 (#344): `sales.review` is the permission of the section 5.9 writes."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 15, 0)


def test_the_contract_is_v0_16() -> None:
    """v0.16 (#310): a line charged at another price than the menu's raises `price_changed`,
    which holds the sale (`HoldCause.price_changed`); a menu item can be `open_price`."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 16, 0)


def test_the_contract_is_v0_17() -> None:
    """v0.17 (#383): a closed shift's report lists the sales that moved after its count
    (`ShiftReport.moved_sales`)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 17, 0)


def test_the_contract_is_v0_18() -> None:
    """v0.18 (#462): a menu item can be `sold_by_weight` (any quantity, its price per kilo still
    checked); an archived option or another tax rate than the menu's raises `price_changed`."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 18, 0)


def test_the_contract_is_v0_19() -> None:
    """v0.19 (#410): a register's next drawer is counted in the location's open days
    (section 5.5 rule 3)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 19, 0)


def test_the_contract_is_v0_20() -> None:
    """v0.20 (#457): a held merge's review row names where a clearance moves its lines
    (`SalesReviewItem.lines_go_to_order_id`), and a clearance may send it back to be checked."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 20, 0)


def test_the_contract_is_v0_21() -> None:
    """v0.21 (#470): a line of an item sold by weight under 1 g (0.001) raises `price_changed`."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 21, 0)


def test_the_contract_is_v0_21_1() -> None:
    """v0.21.1 (#472): a clear with no `lines_go_to_order_id` of a held merge whose lines would
    go down a chain is answered `426 upgrade_required`, and the server's shift report counts a
    cleared merge as no ticket, like the day's sales."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 21, 1)


def test_the_contract_is_v0_21_2() -> None:
    """v0.21.2 (#456): the review lines of a held merge and of a merged-away order say that
    clearing moves the products and the payment stays."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 21, 2)


def test_the_contract_is_v0_22() -> None:
    """v0.22 (#463): a line received on another business date than its order's is also checked
    against that day's menu, and the real API serves the menu item routes."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 22, 0)


def test_the_contract_is_v0_22_1() -> None:
    """v0.22.1 (#485): the review line of a held merge says the products move only when the
    order the merge ends in counts."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 22, 1)


def test_the_contract_is_v0_22_3_or_later() -> None:
    """v0.22.2 (#466): moved sales know when an order's end was first stored (text only).
    v0.22.3 (#296): a fact older than what it acts on is a reset clock (text only)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 22, 3)


def test_the_contract_is_v0_22_4_or_later() -> None:
    """v0.22.4 (#473), text only: a new line's tax rate is the tenant's default in effect on its
    order's business date; a line received on another business date may be at the rate of the
    day received, or at its order's day's when that is not lower."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 22, 4)


def test_the_contract_is_v0_23_0_or_later() -> None:
    """v0.23.0 (#410, ERMO's answer): late cash taken while no shift of the register is open
    goes to the first one opened after it (no new field)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 23, 0)


def test_the_contract_is_v0_24_0() -> None:
    """v0.24.0 (#477, proposed): `MenuItem.min_weight_kg`, the least a line of an item sold by
    weight may weigh."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 24, 0)


def test_the_contract_is_v0_37_0() -> None:
    """v0.37.0 (#750, proposed): `MenuItem.min_price`, an open-price dish's own price floor."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 37, 0)


def test_the_contract_is_v0_24_1() -> None:
    """v0.24.1 (#476), no new field: moved sales read an order's end columns as the server last
    stored them by the count."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 24, 1)


def test_the_contract_is_v0_25_0() -> None:
    """v0.25.0 (#325, proposed): `PATCH /v1/devices/{id}` renames a device (`DeviceUpdate`)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 25, 0)
    assert DeviceUpdate(name="Barra").name == "Barra"
    for bad in ("", " ", "x" * 121):
        with pytest.raises(ValidationError):
            DeviceUpdate(name=bad)
    with pytest.raises(ValidationError):
        DeviceUpdate.model_validate({})


def test_the_contract_is_v0_25_1() -> None:
    """v0.25.1 (#481), no new field: a table merge's copy of a line is checked against that
    line, not the menu (`price_changed`)."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 25, 1)


def test_the_contract_is_v0_26_0() -> None:
    """v0.26.0 (#416, proposed): `GET /v1/shifts/{id}/stray-payments` pages every stray payment
    of a shift; the report's description points to it."""
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 26, 0)
    omitted = ShiftReport.model_json_schema()["properties"]["stray_payments_omitted"]
    assert "/v1/shifts/{id}/stray-payments" in omitted["description"]


def test_a_pairing_carries_a_retry_secret_of_32_random_bytes() -> None:
    """#321: the same code and the same `device_id` pair again only with the same secret, so a
    photographed QR and a device id read off an order do not get a second token."""
    assert _pair(TOKEN).retry_secret == SECRET
    with pytest.raises(ValidationError):
        PairRequest.model_validate(
            {"code": TOKEN, "device_id": str(UUID(int=2)), "platform": "android",
             "app_version": "0.5.0"}
        )  # fmt: skip
    for bad in ("", "s" * 42, "s" * 44, "s" * 42 + "=", "s" * 42 + "+", " " + "s" * 42):
        with pytest.raises(ValidationError):
            _pair(TOKEN, retry_secret=bad)


def test_an_app_version_is_not_blank_and_at_most_64_characters() -> None:
    """#323: what the real server refuses, the contract refuses."""
    assert _pair(TOKEN, app_version="1" * 64).app_version == "1" * 64
    for bad in ("", " ", "\t", chr(0xA0), "1" * 65):  # a no-break space is blank too
        with pytest.raises(ValidationError):
            _pair(TOKEN, app_version=bad)


TYPED = "K7QM-4XD2"
NOT_TYPED = [
    "K7QM4XD2",  # no dash: the app writes it in, the server takes one shape
    "k7qm-4xd2",  # lower case
    "K7QM-4XD",  # one short
    "K7QM-4XD22",  # one too many
    "K7QM-4XD0",  # 0, O, 1 and I are not in the alphabet: they are read wrong
    "K7QM-4XDO",
    "K7QM-4XD1",
    "K7QI-4XD2",
    " K7QM-4XD2",
    "K7QM-4XD2\n",
    "K7Q-M4XD2",
]


def test_a_typed_code_has_one_shape_and_pairs_like_a_token() -> None:
    """TM-319 (v0.44.0, proposed): a register with no camera pairs with 8 letters and digits."""
    assert PAIRING_TYPED_ALPHABET == "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    assert PairingCodeLookup(code=TYPED).code == TYPED
    assert _pair(TYPED).code == TYPED
    for bad in NOT_TYPED:
        with pytest.raises(ValidationError):
            PairingCodeLookup(code=bad)
        with pytest.raises(ValidationError):
            _pair(bad)


def test_the_manager_chooses_a_typed_code_and_it_has_no_qr() -> None:
    assert PairingCodeCreate(location_id=LOC, device_name="Caja 2").way is PairingWay.qr
    typed_create = PairingCodeCreate.model_validate(
        {"location_id": str(LOC), "device_name": "Caja 2", "way": "typed"}
    )
    assert typed_create.way is PairingWay.typed
    with pytest.raises(ValidationError):
        PairingCodeCreate.model_validate(
            {"location_id": str(LOC), "device_name": "Caja 2", "way": "sms"}
        )
    typed = PairingCode.model_validate(
        {
            "id": str(LOC),
            "code": TYPED,
            "way": "typed",
            "qr_text": None,
            "location_id": str(LOC),
            "expires_at": T0,
        }
    )
    assert typed.qr_text is None
    # a typed code drawn as a QR, or a QR code with no QR text, or a way that does not fit
    for bad in (
        {"code": TYPED, "way": "typed", "qr_text": PAIRING_QR_PREFIX + TYPED},
        {"code": TOKEN, "way": "typed", "qr_text": None},
        {"code": TYPED, "way": "qr", "qr_text": None},
        {"code": TOKEN, "way": "qr", "qr_text": None},
        {"code": TYPED, "way": "qr", "qr_text": PAIRING_QR_PREFIX + TYPED},
    ):
        with pytest.raises(ValidationError):
            PairingCode.model_validate(
                {"id": str(LOC), "location_id": str(LOC), "expires_at": T0, **bad}
            )


def test_the_contract_is_v0_44() -> None:
    assert tuple(int(part) for part in API_VERSION.split(".")) >= (0, 44, 0)


def test_a_device_name_on_the_qr_is_not_blank() -> None:
    """#323: the database refuses a name of spaces, so the model does too."""
    for bad in (" ", "\t\n"):
        with pytest.raises(ValidationError):
            PairingCodeCreate(location_id=LOC, device_name=bad)
