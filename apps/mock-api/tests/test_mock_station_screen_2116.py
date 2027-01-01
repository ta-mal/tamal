"""TM-2116 (proposed, recommended default "recibe-en-pantalla", waiter loop r119) in the mock.

A Cocina screen says which station it shows on every pull (`screen_station_id`); the server keeps
its own clock of that pull and tells every tablet (`station_screens`). A station's
`receives_on_screen` is a manager's setting: only `catalog.write` changes it, and the server
enforces that. With the setting on and a screen seen less than 2 minutes ago (server time), a send
with no printer counts as reached; with no screen for 2 minutes, or the setting off, the waiter
keeps #1130's warning.
"""

import datetime as dt
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from test_mock_personal_al_momento_1764 import Tablet

from tamal_contracts import catalog as c
from tamal_contracts.sync import PullResponse
from tamal_mock_api import demo, routes_pos
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE
from tamal_pos_core.station_screen import screen_reaches

client = TestClient(app)
LOC = str(demo.LOC)
COCINA = demo.STATION["cocina"]
BARRA = demo.STATION["barra"]
T0 = dt.datetime(2026, 12, 29, 20, 0, tzinfo=dt.UTC)


@pytest.fixture(autouse=True)
def _own_clock(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[dt.datetime]]:
    """The server's clock, moved by each test; screens noted by other tests are forgotten."""
    clock = [T0]
    monkeypatch.setattr(routes_pos, "_now", lambda: clock[0])
    STATE.screens.clear()
    yield clock
    STATE.screens.clear()
    # The setting goes back to off for the tests after these (the mock never resets).
    for station in (COCINA, BARRA):
        client.patch(
            f"/v1/stations/{station}",
            json={"receives_on_screen": False},
            headers={"Authorization": "Bearer mock-owner"},
        )


def _pull(tablet: Tablet, screen: object = None) -> PullResponse:
    params: dict[str, str | int] = {"location_id": LOC, "cursor": "0", "limit": 1}
    if screen is not None:
        params["screen_station_id"] = str(screen)
    answer = client.get("/v1/pos/sync/pull", params=params, headers=tablet.headers)
    assert answer.status_code == 200, answer.text
    return PullResponse.model_validate(answer.json())


def _reached(page: PullResponse, station: object, on: bool) -> bool:
    seen = next((s.seen_at for s in page.station_screens if s.station_id == station), None)
    return screen_reaches(receives_on_screen=on, seen_at=seen, now=page.server_time, online=True)


def test_setting_on_with_a_screen_seen_means_reached(_own_clock: list[dt.datetime]) -> None:
    cocina, mesas = Tablet("tm2116-a"), Tablet("tm2116-a")
    _pull(cocina, COCINA)
    _own_clock[0] = T0 + dt.timedelta(seconds=30)
    page = _pull(mesas)
    assert [(s.station_id, s.seen_at) for s in page.station_screens] == [(COCINA, T0)]
    assert _reached(page, COCINA, on=True)
    # Only the station the screen shows: Barra has no screen, so it keeps the warning.
    assert not _reached(page, BARRA, on=True)


def test_setting_on_with_no_screen_for_two_minutes_means_the_warning(
    _own_clock: list[dt.datetime],
) -> None:
    cocina, mesas = Tablet("tm2116-b"), Tablet("tm2116-b")
    _pull(cocina, COCINA)
    _own_clock[0] = T0 + dt.timedelta(minutes=2)
    page = _pull(mesas)
    assert not _reached(page, COCINA, on=True)
    # The screen pulls again: reached again, on the server's clock of that pull.
    _pull(cocina, COCINA)
    assert _reached(_pull(mesas), COCINA, on=True)


def test_a_screen_that_closes_or_moves_ends_its_sighting_at_once(
    _own_clock: list[dt.datetime],
) -> None:
    cocina, mesas = Tablet("tm2116-f"), Tablet("tm2116-f")
    _pull(cocina, COCINA)
    _own_clock[0] = T0 + dt.timedelta(seconds=5)
    # The cook picked Barra: Cocina has no screen any more, well before 2 minutes.
    _pull(cocina, BARRA)
    page = _pull(mesas)
    assert not _reached(page, COCINA, on=True)
    assert _reached(page, BARRA, on=True)
    # The screen closed: no station of that tablet counts.
    _pull(cocina)
    assert _pull(mesas).station_screens == []


def test_the_setting_a_manager_sets_reaches_every_tablet() -> None:
    mesas = Tablet("tm2116-g")
    cursor = mesas.snapshot().cursor
    done = client.patch(
        f"/v1/stations/{COCINA}",
        json={"receives_on_screen": True, "name": "Cocina renombrada"},
        headers={"Authorization": "Bearer mock-manager"},
    )
    assert done.status_code == 200, done.text
    pulled = mesas.pull(cursor).changes.stations.upserts
    assert [(s.id, s.receives_on_screen, s.name) for s in pulled] == [(COCINA, True, "Cocina")]
    assert {s.id: s.receives_on_screen for s in mesas.snapshot().stations}[COCINA] is True


def test_setting_off_keeps_todays_flow() -> None:
    cocina, mesas = Tablet("tm2116-c"), Tablet("tm2116-c")
    _pull(cocina, COCINA)
    page = _pull(mesas)
    assert not _reached(page, COCINA, on=False)
    # And the demo's stations start with the setting off.
    snap = mesas.snapshot()
    assert {s.id: s.receives_on_screen for s in snap.stations} == {COCINA: False, BARRA: False}


def test_a_pull_that_names_no_screen_marks_none() -> None:
    _pull(Tablet("tm2116-d"))
    assert _pull(Tablet("tm2116-d")).station_screens == []


def test_a_screen_station_that_is_not_a_uuid_is_refused() -> None:
    answer = client.get(
        "/v1/pos/sync/pull",
        params={"location_id": LOC, "cursor": "0", "screen_station_id": "cocina"},
        headers=Tablet("tm2116-e").headers,
    )
    assert answer.status_code == 422, answer.text


@pytest.mark.parametrize("role", ["waiter", "cashier", "kitchen", "support"])
def test_only_the_station_settings_permission_changes_the_setting(role: str) -> None:
    refused = client.patch(
        f"/v1/stations/{COCINA}",
        json={"receives_on_screen": True},
        headers={"Authorization": f"Bearer mock-{role}"},
    )
    assert refused.status_code == 403, refused.text


@pytest.mark.parametrize("role", ["owner", "admin", "manager"])
def test_a_manager_turns_the_setting_on(role: str) -> None:
    done = client.patch(
        f"/v1/stations/{COCINA}",
        json={"receives_on_screen": True},
        headers={"Authorization": f"Bearer mock-{role}"},
    )
    assert done.status_code == 200, done.text
    assert c.Station.model_validate(done.json()).receives_on_screen is True
