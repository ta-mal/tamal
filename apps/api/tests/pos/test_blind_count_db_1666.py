"""#1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2) against the database.

The report of a shift still open holds what its drawer should hold (`expected_cash`), which the
cashier counting the drawer must not see. A device token names nobody, so
`GET /v1/pos/shifts/{id}/report` answers an open shift `403`; `GET /v1/shifts/{id}` answers it only
to someone who may reopen (`pos.reopen`). A counted shift is answered as before, to both."""

from collections.abc import Iterator
from typing import Any

import pytest
from pairing_rig import MANAGER, OWNER, Pairing
from push_rig import Rig
from shift_rig import FLOAT, Day, a_shift, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@pytest.fixture
def day(world: tuple[Rig, Pairing]) -> Day:
    return push_day(*world)


def _open_drawer(day: Day) -> p.Shift:
    """A Centro drawer opened by the day's cashier and not counted yet."""
    shift = a_shift(day.centro, day.shift.location_id, day.cashier, closed=False)
    answer = day.rig.push(day.centro, shifts=[shift], sent=shift.opened_at)
    assert [r.outcome for r in answer.results] == [PushOutcome.applied], answer
    return shift


def _error(answer: Any) -> tuple[int, str]:
    return answer.status_code, answer.json()["error"]["code"]


def test_a_device_never_gets_an_open_drawers_report(day: Day) -> None:
    shift = _open_drawer(day)
    answer = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert _error(answer) == (403, "forbidden")
    assert "expected_cash" not in answer.text


def test_a_cashier_never_gets_it_and_someone_who_may_reopen_does(day: Day) -> None:
    shift = _open_drawer(day)
    path = f"/v1/shifts/{shift.id}"
    assert _error(day.user_get(day.qr.cashier(), path)) == (403, "forbidden")
    # support reads reports but may not reopen: an open drawer is not theirs to see either
    assert _error(day.user_get(day.qr.cashier("support"), path)) == (403, "forbidden")
    for who in (OWNER, MANAGER):
        seen = day.user_get(who, path)
        assert seen.status_code == 200, seen.text
        report = p.ShiftReport.model_validate(seen.json())
        assert report.counted_cash is None and report.expected_cash == FLOAT


def test_a_counted_drawer_is_answered_as_before(day: Day) -> None:
    counted = day.device_get(day.centro, f"/v1/pos/shifts/{day.shift.id}/report")
    assert counted.status_code == 200, counted.text
    support = day.user_get(day.qr.cashier("support"), f"/v1/shifts/{day.shift.id}")
    assert support.status_code == 200, support.text
    assert support.json() == counted.json()
