"""#1923 (proposed, recommended default "apartar-mesa"): which hold and which service mark of a
table stand, in any order of arrival; what each change needs; the name as stored.

The cases are the contract's (`packages/api-contracts/vectors/table_marks.json`): the mock, the
database and the tablet run the same ones.
"""

import datetime as dt
import itertools
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from tamal_contracts.table_marks import TableMarkKind, clean_hold_name, permission_for
from tamal_pos_core.table_marks import (
    HoldMark,
    ServiceMark,
    hold_stands,
    service_stands,
    settle_hold,
    settle_service,
)

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/table_marks.json").read_text()
)


def _hold(raw: dict[str, Any] | None) -> HoldMark | None:
    if raw is None:
        return None
    return HoldMark(
        raw["held"],
        dt.datetime.fromisoformat(raw["at"]),
        raw.get("held_for"),
        raw.get("name"),
        UUID(raw["by"]),
    )


def _service(raw: dict[str, Any] | None) -> ServiceMark | None:
    if raw is None:
        return None
    return ServiceMark(raw["out"], dt.datetime.fromisoformat(raw["at"]), UUID(raw["by"]))


@pytest.mark.parametrize("case", VECTORS["hold_stands"], ids=lambda c: c["name"])
def test_the_latest_hold_stands_and_ties_pick_one(case: dict[str, Any]) -> None:
    incoming = _hold(case["incoming"])
    assert incoming is not None
    assert hold_stands(_hold(case["held"]), incoming) is case["stands"]


@pytest.mark.parametrize("case", VECTORS["hold_orders"], ids=lambda c: c["name"])
def test_holds_from_several_tablets_end_the_same_in_every_order(case: dict[str, Any]) -> None:
    marks = [m for m in (_hold(raw) for raw in case["marks"]) if m is not None]
    for order in itertools.permutations(marks):
        assert settle_hold(None, order) == _hold(case["ends"]), order


@pytest.mark.parametrize("case", VECTORS["service_stands"], ids=lambda c: c["name"])
def test_the_latest_service_mark_stands(case: dict[str, Any]) -> None:
    incoming = _service(case["incoming"])
    assert incoming is not None
    assert service_stands(_service(case["held"]), incoming) is case["stands"]


@pytest.mark.parametrize("case", VECTORS["service_orders"], ids=lambda c: c["name"])
def test_service_marks_end_the_same_in_every_order(case: dict[str, Any]) -> None:
    marks = [m for m in (_service(raw) for raw in case["marks"]) if m is not None]
    for order in itertools.permutations(marks):
        assert settle_service(None, order) == _service(case["ends"]), order


@pytest.mark.parametrize("case", VECTORS["permission"], ids=lambda c: f"{c['kind']}-{c['on']}")
def test_who_may_change_each_fact(case: dict[str, Any]) -> None:
    assert permission_for(TableMarkKind(case["kind"])).value == case["needs"]


@pytest.mark.parametrize("case", VECTORS["names"], ids=lambda c: repr(c["raw"]))
def test_the_name_as_stored(case: dict[str, Any]) -> None:
    assert clean_hold_name(case["raw"]) == case["clean"]
