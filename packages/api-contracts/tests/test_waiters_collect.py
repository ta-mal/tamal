"""#1250 (contract v0.79.0): a location may let its waiters collect at the table
(`Location.waiters_collect`, off by default), and the corte lists the cash those waiters handed in
(`ShiftReport.hand_ins`). Both are additive; the old behaviour is the default."""

import datetime as dt
from uuid import uuid4

from tamal_contracts import identity as i
from tamal_contracts import pos as p


def _location(**extra: object) -> i.Location:
    return i.Location(
        id=uuid4(),
        name="Centro",
        timezone="America/Mexico_City",
        business_day_cutoff=dt.time(5, 0),
        version=1,
        **extra,  # type: ignore[arg-type]
    )


def test_a_location_starts_with_waiters_not_collecting() -> None:
    assert _location().waiters_collect is False


def test_a_location_can_let_its_waiters_collect() -> None:
    assert _location(waiters_collect=True).waiters_collect is True


def test_a_new_location_and_an_update_carry_the_setting() -> None:
    assert i.LocationCreate(name="Centro", timezone="America/Mexico_City").waiters_collect is False
    assert i.LocationUpdate(waiters_collect=True).model_fields_set == {"waiters_collect"}
    assert i.LocationUpdate().waiters_collect is None


def test_a_hand_in_names_the_waiter_and_adds_up() -> None:
    row = p.HandIn(staff_id=uuid4(), count=2, amount=45000, tips=5000)
    assert (row.count, row.amount, row.tips) == (2, 45000, 5000)


def test_a_report_has_no_hand_ins_by_default() -> None:
    fields = p.ShiftReport.model_fields
    assert fields["hand_ins"].default == []
    assert fields["hand_ins_omitted"].default == 0
