"""#1201 (contract v0.61.0): what a location tells its POS devices to offer: the quick notes
(one-tap chips on the note sheet) and whether the order shows the seat strip. Both are additive and
have the old behaviour as their default: no quick notes of its own (the app's starter list shows),
seats off."""

import datetime as dt
from uuid import uuid4

import pytest
from pydantic import ValidationError

from tamal_contracts import identity as i


def _location(**extra: object) -> i.Location:
    return i.Location(
        id=uuid4(),
        name="Centro",
        timezone="America/Mexico_City",
        business_day_cutoff=dt.time(5, 0),
        version=1,
        **extra,  # type: ignore[arg-type]
    )


def test_a_location_with_nothing_set_keeps_the_old_behaviour() -> None:
    here = _location()
    assert here.quick_notes == []
    assert here.seats_enabled is False


def test_a_location_holds_its_quick_notes_and_seats() -> None:
    here = _location(quick_notes=["Sin cebolla", "Bien dorado"], seats_enabled=True)
    assert here.quick_notes == ["Sin cebolla", "Bien dorado"]
    assert here.seats_enabled is True


@pytest.mark.parametrize(
    "bad",
    [
        ["   "],  # blank
        [""],
        ["Sin cebolla, sin sal"],  # a comma would split into two parts on the order's note
        ["x" * 41],  # one chip is a short phrase
        ["Sin cebolla", "sin cebolla"],  # the same note twice, whatever the case
        [f"Nota {n}" for n in range(13)],  # more than 12 chips do not fit the sheet
    ],
)
def test_quick_notes_that_cannot_be_chips_are_refused(bad: list[str]) -> None:
    with pytest.raises(ValidationError):
        _location(quick_notes=bad)
    with pytest.raises(ValidationError):
        i.LocationUpdate(quick_notes=bad)
    with pytest.raises(ValidationError):
        i.LocationCreate(name="Centro", timezone="America/Mexico_City", quick_notes=bad)


def test_a_note_is_stored_trimmed() -> None:
    assert _location(quick_notes=["  Sin cebolla "]).quick_notes == ["Sin cebolla"]


def test_the_update_changes_each_one_alone() -> None:
    assert i.LocationUpdate(seats_enabled=True).model_fields_set == {"seats_enabled"}
    assert i.LocationUpdate(quick_notes=[]).model_fields_set == {"quick_notes"}
    assert i.LocationUpdate().quick_notes is None


def test_a_new_location_starts_with_the_defaults() -> None:
    made = i.LocationCreate(name="Centro", timezone="America/Mexico_City")
    assert made.quick_notes == []
    assert made.seats_enabled is False
