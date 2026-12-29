"""TM-2116 (proposed, recommended default "recibe-en-pantalla", waiter loop r119): a station that
reads its tickets on the Cocina screen.

A station with `receives_on_screen` on and no printer on the tablet counts as reached when the
server answered a pull of a Cocina screen showing that station less than 2 minutes ago (server
time) and the tablet is online; otherwise the waiter keeps #1130's warning, so a ticket is never
silently lost. The cases are shared with the tablet (`vectors/station_screen.json`).
"""

import datetime as dt
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from tamal_contracts.sync import StationScreen
from tamal_pos_core.station_screen import (
    SCREEN_FRESH,
    note_screen,
    screen_reaches,
    station_screens,
)

VECTORS = json.loads((Path(__file__).parent / "vectors/station_screen.json").read_text())
CASES: list[dict[str, Any]] = VECTORS["cases"]
NOW = dt.datetime.fromisoformat(VECTORS["now"])
COCINA = UUID(int=1)
BARRA = UUID(int=2)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_shared_cases(case: dict[str, Any]) -> None:
    ago = case["seen_ago_s"]
    seen = None if ago is None else NOW - dt.timedelta(seconds=ago)
    reached = screen_reaches(
        receives_on_screen=case["on"], seen_at=seen, now=NOW, online=case["online"]
    )
    assert reached is case["expect"]


def test_the_window_is_two_minutes() -> None:
    assert dt.timedelta(minutes=2) == SCREEN_FRESH


def test_a_screen_pull_notes_its_station_at_the_servers_time() -> None:
    seen = note_screen({}, COCINA, NOW)
    assert seen == {COCINA: NOW}
    later = NOW + dt.timedelta(seconds=5)
    assert note_screen(seen, COCINA, later) == {COCINA: later}


def test_a_pull_that_shows_no_screen_notes_nothing() -> None:
    seen = {COCINA: NOW}
    assert note_screen(seen, None, NOW + dt.timedelta(minutes=5)) == seen


def test_a_station_the_server_does_not_know_is_not_noted() -> None:
    assert note_screen({}, BARRA, NOW, known={COCINA}) == {}
    assert note_screen({}, COCINA, NOW, known={COCINA}) == {COCINA: NOW}


def test_a_clock_going_back_never_moves_a_screen_back() -> None:
    seen = {COCINA: NOW}
    assert note_screen(seen, COCINA, NOW - dt.timedelta(seconds=30)) == seen


def test_the_list_names_only_the_stations_asked_for_in_a_stable_order() -> None:
    seen = {BARRA: NOW, COCINA: NOW - dt.timedelta(seconds=40), UUID(int=9): NOW}
    assert station_screens(seen, [BARRA, COCINA]) == [
        StationScreen(station_id=COCINA, seen_at=NOW - dt.timedelta(seconds=40)),
        StationScreen(station_id=BARRA, seen_at=NOW),
    ]
    assert station_screens(seen, None) == [
        StationScreen(station_id=COCINA, seen_at=NOW - dt.timedelta(seconds=40)),
        StationScreen(station_id=BARRA, seen_at=NOW),
        StationScreen(station_id=UUID(int=9), seen_at=NOW),
    ]
