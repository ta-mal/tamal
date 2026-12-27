"""#1728 (proposed, recommended default "agotado-por-hoy"): a dish marked agotado "Por hoy" ends
by itself at the start of the location's next business day; "Hasta que lo quite" stays.

The cases are shared (`packages/pos-core/tests/vectors/sold_out_day.json`): the tablet
(`apps/app/src/local/soldOutDay.vectors.test.ts`), the mock and the database run the same ones.
"""

import datetime as dt
import itertools
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from tamal_contracts.availability import SoldOutUntil
from tamal_pos_core.availability import (
    Mark,
    mark_stands,
    settle,
    shown_available,
    sold_out_ends_at,
)

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parent / "vectors" / "sold_out_day.json").read_text()
)


def _at(raw: str) -> dt.datetime:
    return dt.datetime.fromisoformat(raw)


def _mark(raw: dict[str, Any]) -> Mark:
    return Mark(raw["available"], _at(raw["at"]), SoldOutUntil(raw["until"]), UUID(raw["by"]))


@pytest.mark.parametrize("case", VECTORS["ends"], ids=lambda c: c["name"])
def test_por_hoy_ends_at_the_next_business_day_start(case: dict[str, Any]) -> None:
    ends = sold_out_ends_at(
        _at(case["changed_at"]), case["timezone"], dt.time.fromisoformat(case["cutoff"])
    )
    assert ends == _at(case["ends_at"])
    assert ends.utcoffset() == dt.timedelta(0)


@pytest.mark.parametrize("case", VECTORS["shown"], ids=lambda c: c["name"])
def test_a_dish_shows_for_sale_from_the_end_on_the_servers_clock(case: dict[str, Any]) -> None:
    ends = None if case["ends_at"] is None else _at(case["ends_at"])
    assert shown_available(case["available"], ends, _at(case["now"])) is case["shown"]


@pytest.mark.parametrize("case", VECTORS["stands"], ids=lambda c: c["name"])
def test_the_kind_and_the_person_settle_an_equal_clock(case: dict[str, Any]) -> None:
    assert mark_stands(_mark(case["held"]), _mark(case["incoming"])) is case["stands"]


@pytest.mark.parametrize("case", VECTORS["orders"], ids=lambda c: c["name"])
def test_several_devices_end_the_same_in_every_order(case: dict[str, Any]) -> None:
    marks = [_mark(raw) for raw in case["marks"]]
    for order in itertools.permutations(marks):
        assert settle(None, order) == _mark(case["ends"]), order


def test_not_the_tablets_midnight() -> None:
    """A dish marked at 21:04 is still agotado at 00:30 local, and for sale at 05:00."""
    marked = dt.datetime(2026, 12, 26, 21, 4, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
    ends = sold_out_ends_at(marked, "America/Mexico_City", dt.time(5, 0))
    midnight = dt.datetime(2026, 12, 27, 0, 30, tzinfo=marked.tzinfo)
    assert not shown_available(False, ends, midnight)
    assert shown_available(False, ends, midnight.replace(hour=5, minute=0))


def test_an_available_mark_ignores_its_kind_and_person() -> None:
    """Who put a dish back, and the kind, change nothing once it is for sale: back marks at one
    instant are the same mark."""
    at = dt.datetime(2026, 12, 26, 21, tzinfo=dt.UTC)
    one = Mark(True, at, SoldOutUntil.removed, UUID(int=1))
    two = Mark(True, at, SoldOutUntil.day_end, UUID(int=2))
    assert mark_stands(one, two) and mark_stands(two, one)
