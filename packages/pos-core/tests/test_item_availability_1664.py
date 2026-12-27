"""#1664 (proposed, recommended default "cocina-agota"): which mark of a dish stands, in any order
of arrival, and when a cook's own PIN session stands behind a mark with no manager's PIN.

The cases are the contract's (`packages/api-contracts/vectors/item_availability.json`): the
database (`apps/api/tests/pos/test_kitchen_sold_out_db_1664.py`) and the mock run the same ones.
"""

import datetime as dt
import itertools
import json
from pathlib import Path
from typing import Any

import pytest

from tamal_pos_core.availability import Mark, kitchen_mark_in_window, mark_stands, settle

VECTORS: dict[str, Any] = json.loads(
    (
        Path(__file__).parents[3] / "packages/api-contracts/vectors/item_availability.json"
    ).read_text()
)


def _mark(raw: dict[str, Any] | None) -> Mark | None:
    if raw is None:
        return None
    return Mark(raw["available"], dt.datetime.fromisoformat(raw["at"]))


@pytest.mark.parametrize("case", VECTORS["stands"], ids=lambda c: c["name"])
def test_the_latest_clock_stands_and_sold_out_wins_a_tie(case: dict[str, Any]) -> None:
    incoming = _mark(case["incoming"])
    assert incoming is not None
    assert mark_stands(_mark(case["held"]), incoming) is case["stands"]


@pytest.mark.parametrize("case", VECTORS["orders"], ids=lambda c: c["name"])
def test_marks_from_several_devices_end_the_same_in_every_order(case: dict[str, Any]) -> None:
    marks = [m for m in (_mark(raw) for raw in case["marks"]) if m is not None]
    ends = _mark(case["ends"])
    for order in itertools.permutations(marks):
        assert settle(None, order) == ends, order


@pytest.mark.parametrize("case", VECTORS["window"], ids=lambda c: c["name"])
def test_a_cooks_session_stands_behind_a_mark_only_inside_its_window(case: dict[str, Any]) -> None:
    assert (
        kitchen_mark_in_window(
            dt.datetime.fromisoformat(case["started"]),
            dt.datetime.fromisoformat(case["changed"]),
            dt.datetime.fromisoformat(case["received"]),
        )
        is case["in"]
    )


def test_the_window_reads_the_servers_clock_not_only_the_tablets() -> None:
    """CLAUDE.md (2026-12-21): a window that lets staff skip a manager's PIN is enforced by the
    server's clock too. A mark dated inside the session but received a day later is out."""
    started = dt.datetime(2026, 12, 26, 8, tzinfo=dt.UTC)
    assert kitchen_mark_in_window(started, started + dt.timedelta(hours=1), started)
    assert not kitchen_mark_in_window(
        started, started + dt.timedelta(hours=1), started + dt.timedelta(days=1)
    )
