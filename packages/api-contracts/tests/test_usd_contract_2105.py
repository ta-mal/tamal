"""TM-2105 (proposed, recommended default, waiter loop r116): a guest pays in US dollars.

A manager sets today's rate (pesos per dollar, a decimal string); a dollar payment is cash whose
`tendered` is the dollars' peso value, rounded once, half up, to the whole centavo
(`money.usd_value`). Change is always in pesos. A payment with a missing or wrong rate is never
refused here: the server flags it (`SyncFlag.dollar_rate_mismatch`, pos-core)."""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID

import pytest
from pydantic import TypeAdapter, ValidationError

from tamal_contracts import pos as p
from tamal_contracts.common import UsdRate
from tamal_contracts.money import usd_value
from tamal_contracts.sync import PosSettings

T0 = dt.datetime(2026, 12, 29, 14, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
RATE: TypeAdapter[D] = TypeAdapter(UsdRate)


def _payment(**fields: Any) -> p.Payment:
    base: dict[str, Any] = {
        "id": UUID(int=1),
        "check_id": UUID(int=2),
        "shift_id": UUID(int=3),
        "method": "cash",
        "amount": 30000,
        "tendered": 34500,
        "change": 4500,
        "usd": {"amount": 2000, "rate": "17.25"},
        "created_at": T0.isoformat(),
        "created_by": str(UUID(int=4)),
        "device_id": str(UUID(int=5)),
    }
    return p.Payment.model_validate(base | fields)


@pytest.mark.parametrize("rate", ["17.25", "0.0001", "9999.9999", "17", "20.1234"])
def test_a_rate_is_a_decimal_string_above_0_below_10000_with_up_to_4_decimals(rate: str) -> None:
    assert RATE.validate_python(rate) == D(rate)
    assert RATE.dump_python(D(rate), mode="json") == rate


@pytest.mark.parametrize("rate", ["0", "0.0000", "-1", "10000", "17.12345", "abc", 17.25, 17])
def test_a_rate_out_of_bounds_or_not_a_string_is_refused(rate: object) -> None:
    with pytest.raises(ValidationError):
        RATE.validate_python(rate)


@pytest.mark.parametrize(
    ("cents", "rate", "pesos"),
    [
        (2000, "17.25", 34500),  # US$20.00 at 17.25 = $345.00
        (1, "17.255", 17),  # 17.255 centavos -> 17
        (110, "17.5", 1925),  # US$1.10 at 17.5
        (1, "17.5", 18),  # exactly half: up
        (3, "0.5", 2),  # 1.5 -> 2, half up (not to even)
        (5, "0.5", 3),  # 2.5 -> 3, half up (not to even)
        (1, "0.4999", 0),  # below half: down
        (10000, "9999.9999", 99999999),  # US$100 at the top rate
    ],
)
def test_the_peso_value_is_the_cents_times_the_rate_rounded_once_half_up(
    cents: int, rate: str, pesos: int
) -> None:
    assert usd_value(cents, D(rate)) == pesos


def test_a_dollar_payment_keeps_its_dollars_rate_and_peso_value() -> None:
    paid = _payment()
    assert paid.usd == p.UsdTender(amount=2000, rate=D("17.25"))
    assert paid.tendered == usd_value(2000, D("17.25")) == 34500
    wire = paid.model_dump(mode="json")
    assert wire["usd"] == {"amount": 2000, "rate": "17.25"}
    assert p.Payment.model_validate(wire) == paid


def test_a_payment_with_no_dollars_has_usd_null() -> None:
    assert _payment(usd=None).usd is None
    assert "usd" in p.Payment.model_fields and p.Payment.model_fields["usd"].default is None


def test_dollars_need_cash_and_a_tendered() -> None:
    with pytest.raises(ValidationError, match="cash"):
        _payment(method="card", tendered=None, change=None)
    with pytest.raises(ValidationError, match="tendered"):
        _payment(tendered=None, change=None)


def test_a_tendered_that_is_not_the_dollars_peso_value_is_not_refused_here() -> None:
    """The server stores it and flags `dollar_rate_mismatch` (pos-core)."""
    paid = _payment(tendered=34000, change=4000)
    assert paid.tendered == 34000


def test_the_dollars_are_whole_us_cents_above_0() -> None:
    for amount in (0, -1, 12.5, "2000"):
        with pytest.raises(ValidationError):
            p.UsdTender.model_validate({"amount": amount, "rate": "17.25"})


def test_a_dollar_rate_entry_and_the_body_that_sets_it() -> None:
    who, loc = UUID(int=7), UUID(int=8)
    entry = p.DollarRate(
        location_id=loc, business_date=T0.date(), rate=D("17.25"), set_at=T0, set_by=who
    )
    assert entry.model_dump(mode="json")["rate"] == "17.25"
    off = p.DollarRate(location_id=loc, business_date=T0.date(), rate=None, set_at=T0, set_by=who)
    assert off.rate is None
    assert p.DollarRateSet.model_validate({"rate": "18"}).rate == D("18")
    assert p.DollarRateSet.model_validate({"rate": None}).rate is None
    with pytest.raises(ValidationError):
        p.DollarRateSet.model_validate({"rate": "0"})
    with pytest.raises(ValidationError):
        p.DollarRate.model_validate(
            {
                "location_id": str(loc),
                "business_date": "2026-12-29",
                "rate": "17",
                "set_at": "2026-12-29T14:00:00",  # no zone
                "set_by": str(who),
            }
        )


def test_the_flag_exists_and_the_settings_carry_no_rate_by_default() -> None:
    assert p.SyncFlag("dollar_rate_mismatch") is p.SyncFlag.dollar_rate_mismatch
    assert PosSettings.model_fields["dollar_rate"].default is None


def test_a_close_and_the_report_carry_the_dollars() -> None:
    close = p.ShiftClose(
        at=T0,
        by=UUID(int=9),
        counted_cash=0,
        expected_cash=0,
        difference=0,
        counted_usd=2000,
        expected_usd=2000,
    )
    assert (close.counted_usd, close.expected_usd) == (2000, 2000)
    old = p.ShiftClose(at=T0, by=UUID(int=9), counted_cash=0, expected_cash=0, difference=0)
    assert (old.counted_usd, old.expected_usd) == (None, 0)
    fields = p.ShiftReport.model_fields
    assert fields["expected_usd"].default == 0
    assert fields["counted_usd"].default is None
    assert fields["usd_difference"].default is None
