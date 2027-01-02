"""#1923 (proposed, "apartar-mesa"): what a table mark request may say, and the table document."""

import datetime as dt
import uuid
from typing import Any

import pytest
from pydantic import ValidationError

from tamal_contracts.catalog import Table
from tamal_contracts.table_marks import TableMarkKind, TableMarkRequest

SESSION = {
    "id": str(uuid.uuid4()),
    "staff_id": str(uuid.uuid4()),
    "device_id": str(uuid.uuid4()),
    "started_at": "2026-12-28T19:00:00Z",
    "proof": "A" * 43 + "=",
}


def _request(**fields: Any) -> TableMarkRequest:
    body = {"changed_at": "2026-12-28T20:00:00Z", "pin_session": SESSION, **fields}
    return TableMarkRequest.model_validate(body)


def test_a_hold_with_an_hour_and_a_name() -> None:
    req = _request(kind="hold", on=True, held_for="21:00", name="  García ")
    assert req.kind is TableMarkKind.hold
    assert req.name == "García"


def test_a_hold_needs_neither_hour_nor_name() -> None:
    req = _request(kind="hold", on=True)
    assert req.held_for is None and req.name is None


@pytest.mark.parametrize("held_for", ["24:00", "9:00", "21:60", "21h"])
def test_the_hour_is_hh_mm(held_for: str) -> None:
    with pytest.raises(ValidationError):
        _request(kind="hold", on=True, held_for=held_for)


def test_a_long_name_is_refused() -> None:
    with pytest.raises(ValidationError):
        _request(kind="hold", on=True, name="x" * 25)


@pytest.mark.parametrize(
    "fields",
    [
        {"kind": "hold", "on": False, "name": "García"},
        {"kind": "out_of_service", "on": True, "held_for": "21:00"},
        {"kind": "out_of_service", "on": True, "name": "García"},
    ],
)
def test_only_a_hold_carries_an_hour_or_a_name(fields: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _request(**fields)


def test_a_session_is_required() -> None:
    with pytest.raises(ValidationError):
        TableMarkRequest.model_validate(
            {"kind": "hold", "on": True, "changed_at": "2026-12-28T20:00:00Z"}
        )


def test_a_table_of_an_older_server_reads_never_marked() -> None:
    table = Table.model_validate(
        {"id": str(uuid.uuid4()), "area_id": str(uuid.uuid4()), "label": "7", "version": 1}
    )
    assert table.hold is None and table.service is None


def test_a_table_carries_its_hold_and_service() -> None:
    at = dt.datetime(2026, 12, 28, 20, tzinfo=dt.UTC)
    table = Table.model_validate(
        {
            "id": str(uuid.uuid4()),
            "area_id": str(uuid.uuid4()),
            "label": "7",
            "version": 1,
            "hold": {"held": True, "held_for": "21:00", "name": "García", "changed_at": at},
            "service": {"out_of_service": False, "changed_at": at},
        }
    )
    assert table.hold is not None and table.hold.held_for == "21:00"
