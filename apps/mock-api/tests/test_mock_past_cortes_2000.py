"""#2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores") in the mock: the
closed shifts of the last days, to read a corte again and reprint it (`GET /v1/closed-shifts`,
`GET /v1/closed-shifts/{id}`). Whoever holds `pos.shift` may ask; a manager (`reports.read`) gets
every closed shift of the location, a cashier only the ones she opened; an open shift is never
listed or read here; another location answers `404`."""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_staff_today_1736 import _bearer, _pin_token

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
LIST = "/v1/closed-shifts"


def _closed(by: UUID, days_ago: int = 0) -> p.Shift:
    at = dt.datetime.now(dt.UTC) - dt.timedelta(days=days_ago)
    return p.Shift(
        id=uuid4(),
        location_id=demo.LOC,
        device_id=demo.DEVICE,
        business_date=at.date(),
        opened_at=at - dt.timedelta(hours=6),
        opened_by=by,
        opening_float=50000,
        status=p.ShiftStatus.closed,
        close=p.ShiftClose(at=at, by=by, counted_cash=50033, expected_cash=50000, difference=33),
        updated_at=at,
    )


@pytest.fixture
def shifts() -> Iterator[dict[str, p.Shift]]:
    made = {
        "beto": _closed(demo.BETO),
        "marisol": _closed(demo.MARISOL),
        "old": _closed(demo.BETO, days_ago=12),
    }
    for shift in made.values():
        STATE.shifts[shift.id] = (0, shift)
    try:
        yield made
    finally:
        for shift in made.values():
            STATE.shifts.pop(shift.id, None)


def _listed(headers: dict[str, str], **params: str) -> set[UUID]:
    """Every page (other tests push into the mock's one STATE too)."""
    seen: set[UUID] = set()
    cursor: str | None = None
    for _ in range(200):
        # small pages, so the walk crosses pages (the cursor) on the test's own three shifts
        asked = {"limit": "2", **params, **({"cursor": cursor} if cursor else {})}
        answer = client.get(LIST, headers=headers, params=asked)
        assert answer.status_code == 200, answer.text
        page = Page[p.ClosedShift].model_validate(answer.json())
        assert len(page.items) <= 2
        for row in page.items:
            assert row.shift.status is p.ShiftStatus.closed and row.shift.close is not None
            # the row says what the corte it opens says: the server's figures
            assert row == p.ClosedShift.of(STATE.shift_report(row.shift.id))
        seen |= {row.shift.id for row in page.items}
        cursor = page.next_cursor
        if cursor is None:
            return seen
    raise AssertionError("more than 200 pages")


def test_a_cashier_lists_only_the_shifts_she_opened(shifts: dict[str, p.Shift]) -> None:
    seen = _listed(_bearer(_pin_token(demo.BETO)))
    assert shifts["beto"].id in seen and shifts["old"].id in seen
    assert shifts["marisol"].id not in seen
    assert demo.SHIFT not in seen, "an open shift is never listed here"


def test_a_manager_lists_every_closed_shift_of_the_location(shifts: dict[str, p.Shift]) -> None:
    for headers in (_bearer(_pin_token(demo.MARISOL)), _bearer("mock-manager")):
        seen = _listed(headers)
        assert {s.id for s in shifts.values()} <= seen
        assert demo.SHIFT not in seen


def test_the_list_keeps_the_days_asked_for(shifts: dict[str, p.Shift]) -> None:
    start = (dt.datetime.now(dt.UTC) - dt.timedelta(days=7)).date().isoformat()
    seen = _listed(_bearer("mock-manager"), start=start)
    assert shifts["beto"].id in seen and shifts["marisol"].id in seen
    assert shifts["old"].id not in seen


def test_another_location_answers_404(shifts: dict[str, p.Shift]) -> None:
    answer = client.get(LIST, headers=_bearer("mock-manager"), params={"location_id": str(uuid4())})
    assert answer.status_code == 404, answer.text


def test_a_waiter_the_kitchen_and_support_are_refused(shifts: dict[str, p.Shift]) -> None:
    for headers in (
        _bearer(_pin_token(demo.ANA)),
        _bearer(_pin_token(demo.CHUY)),
        _bearer("mock-support"),
    ):
        for path in (LIST, f"{LIST}/{shifts['beto'].id}"):
            answer = client.get(path, headers=headers)
            assert answer.status_code == 403, answer.text
            assert answer.json()["error"]["code"] == "forbidden"


def test_a_cashier_opens_her_own_corte_and_not_another(shifts: dict[str, p.Shift]) -> None:
    beto = _bearer(_pin_token(demo.BETO))
    own = client.get(f"{LIST}/{shifts['beto'].id}", headers=beto)
    assert own.status_code == 200, own.text
    report = p.ShiftReport.model_validate(own.json())
    assert report.shift.id == shifts["beto"].id
    assert report == STATE.shift_report(shifts["beto"].id)
    other = client.get(f"{LIST}/{shifts['marisol'].id}", headers=beto)
    assert other.status_code == 404, other.text


def test_a_manager_opens_any_closed_corte_and_no_open_one(shifts: dict[str, p.Shift]) -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    for key in ("beto", "marisol"):
        answer = client.get(f"{LIST}/{shifts[key].id}", headers=manager)
        assert answer.status_code == 200, answer.text
    open_one = client.get(f"{LIST}/{demo.SHIFT}", headers=manager)
    assert open_one.status_code == 404, "an open shift's drawer stays GET /v1/shifts/{id}'s"
    assert client.get(f"{LIST}/{uuid4()}", headers=manager).status_code == 404
