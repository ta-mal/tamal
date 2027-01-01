"""TM-2258 (ERMO, 2027-01-01, "fondo-corregir"): a mistyped opening float is corrected on Caja.

The wire: `Shift.float_corrections` (added by id), `FloatCorrection`, the flag
`float_corrected`, the report's `float_correction` and `float_corrected_from`, and the manager's
PIN message that signs the correction's shift, id, person, amount and reason."""

import datetime as dt
import json
from typing import Any
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts.pos import (
    FLOAT_CORRECTIONS_MAX,
    FloatCorrection,
    Shift,
    ShiftReport,
    SyncFlag,
)

AT = dt.datetime(2027, 1, 1, 9, 40, 0, 123000, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
SHIFT = UUID("00000000-0000-0000-0000-000000002258")
FIX = UUID("00000000-0000-0000-0000-00000000f1a7")
MANAGER = UUID("00000000-0000-0000-0000-00000000aaaa")
CASHIER = UUID("00000000-0000-0000-0000-00000000bbbb")
DEVICE = UUID("00000000-0000-0000-0000-00000000dddd")


def _shift(**extra: Any) -> dict[str, Any]:
    return {
        "id": str(SHIFT),
        "location_id": "00000000-0000-0000-0000-000000000001",
        "device_id": str(DEVICE),
        "business_date": "2027-01-01",
        "opened_at": "2027-01-01T09:35:00-06:00",
        "opened_by": str(MANAGER),
        "opening_float": 5_000,
        "status": "open",
        "updated_at": "2027-01-01T09:40:00-06:00",
        **extra,
    }


def _fix(n: int = 0, **extra: Any) -> dict[str, Any]:
    return {
        "id": f"00000000-0000-0000-0000-{n:012x}",
        "at": "2027-01-01T09:40:00-06:00",
        "by": str(MANAGER),
        "opening_float": 50_000,
        "reason": "Error de captura",
        **extra,
    }


def test_a_shift_carries_its_float_corrections_and_keeps_the_first_float() -> None:
    shift = Shift.model_validate(_shift(float_corrections=[_fix(1)]))
    assert shift.opening_float == 5_000
    assert [c.opening_float for c in shift.float_corrections] == [50_000]
    assert shift.float_corrections[0].flags == []


def test_an_older_tablets_shift_has_no_corrections() -> None:
    assert Shift.model_validate(_shift()).float_corrections == []


def test_zero_is_a_float_a_correction_may_name() -> None:
    assert FloatCorrection.model_validate(_fix(1, opening_float=0)).opening_float == 0


@pytest.mark.parametrize(
    "bad",
    [{"opening_float": -1}, {"reason": ""}, {"reason": "   "}, {"opening_float": 1.5}],
)
def test_a_correction_needs_a_whole_non_negative_amount_and_a_reason(bad: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        FloatCorrection.model_validate(_fix(1, **bad))


def test_a_manager_named_without_a_proof_is_stored_not_refused() -> None:
    # the server flags it (`identity_unverified`); a sale's drawer is never refused over it
    fix = FloatCorrection.model_validate(_fix(1, authorized_by=str(MANAGER)))
    assert fix.authorization_proof is None


def test_a_correction_is_listed_once() -> None:
    with pytest.raises(ValidationError):
        Shift.model_validate(_shift(float_corrections=[_fix(1), _fix(1)]))


def test_a_shift_holds_at_most_the_cap() -> None:
    fixes = [_fix(n) for n in range(1, FLOAT_CORRECTIONS_MAX + 1)]
    assert len(Shift.model_validate(_shift(float_corrections=fixes)).float_corrections) == 20
    with pytest.raises(ValidationError):
        Shift.model_validate(_shift(float_corrections=[*fixes, _fix(99)]))


def test_the_flag_is_in_the_contract() -> None:
    assert SyncFlag("float_corrected") is SyncFlag.float_corrected


def test_the_report_names_the_correction_that_stands() -> None:
    fields = ShiftReport.model_fields
    assert fields["float_correction"].default is None
    assert fields["float_corrected_from"].default is None


def _message(**change: Any) -> bytes:
    args: dict[str, Any] = {
        "correction_id": FIX,
        "by": CASHIER,
        "opening_float": 50_000,
        "reason": "Error de captura",
    }
    args.update(change)
    return pin.float_correction_authorization_message(MANAGER, DEVICE, SHIFT, AT, **args)


def test_the_managers_pin_signs_the_shift_the_id_the_person_the_amount_and_the_reason() -> None:
    assert _message().decode("ascii").split("\n") == [
        "tamal/pin-authorization/v2",
        str(MANAGER),
        str(DEVICE),
        "shift_float_correction",
        str(SHIFT),
        str(pin.instant_ms(AT)),
        str(FIX),
        str(CASHIER),
        "50000",
        pin.b64("Error de captura".encode()),
    ]
    for change in (
        {"opening_float": 5_000},
        {"by": MANAGER},
        {"reason": "Otro motivo"},
        {"correction_id": SHIFT},
    ):
        assert _message(**change) != _message()


def test_a_float_correction_has_no_amount_free_message() -> None:
    with pytest.raises(ValueError, match="float_correction_authorization_message"):
        pin.authorization_message(MANAGER, DEVICE, pin.FLOAT_CORRECTION_SUBJECT, SHIFT, AT)


def test_a_line_feed_in_the_reason_cannot_pass_for_another_part() -> None:
    assert b"\n" not in _message(reason="Error\nde captura").split(b"\n")[-1]


def test_the_pin_vectors_carry_a_float_correction() -> None:
    from build_vectors import PIN_TARGET

    cases = json.loads(PIN_TARGET.read_text(encoding="utf-8"))["cases"]
    for case in cases:
        signed = case["float_correction_authorization"]
        message = pin.float_correction_authorization_message(
            UUID(signed["staff_id"]),
            UUID(signed["device_id"]),
            UUID(signed["shift_id"]),
            dt.datetime.fromisoformat(signed["at"]),
            correction_id=UUID(signed["correction_id"]),
            by=UUID(signed["by"]),
            opening_float=signed["opening_float"],
            reason=signed["reason"],
        )
        assert message.decode("ascii") == signed["message"]
