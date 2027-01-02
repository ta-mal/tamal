"""#1998 (proposed, recommended default "falta-motivo"): a drawer counted short or over keeps the
cashier's reason (`ShiftClose.note`), and the manager reads it in Alertas as a `cash_difference`.
Only who holds `reports.read` (as `pos_shift`) gets it; a scoped caller sees only its own tablets'
drawers, so browser tests do not see each other's cortes."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.cash_alerts import WINDOW
from tamal_mock_api.state import STATE
from tamal_pos_core import UNCHECKED

client = TestClient(app)
REASON = "Cambio mal dado"


def _as(role: str, scope: str | None = None) -> dict[str, str]:
    headers = {"authorization": f"Bearer mock-{role}"}
    return headers if scope is None else headers | {"x-mock-scope": scope}


def _closed(counted: int, expected: int, note: str | None, at: dt.datetime) -> p.Shift:
    """A drawer of its own on the demo tablet, opened an hour before `at` and counted at `at`."""
    opened = at - dt.timedelta(hours=1)
    shift = demo.OPEN_SHIFT.model_copy(
        update={"id": uuid4(), "opened_at": opened, "updated_at": opened, "received": []}
    )
    close = p.ShiftClose(at=at, by=demo.BETO, counted_cash=counted, expected_cash=expected,
                         difference=counted - expected, note=note)  # fmt: skip
    closed = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at}
    )
    for doc, when in ((shift, opened), (closed, at)):
        request = PushRequest(
            device_id=demo.DEVICE, location_id=demo.LOC, sent_at=when, shifts=as_json([doc])
        )
        results = STATE.push(request, when, device_id=demo.DEVICE, proof_keys=UNCHECKED)
        assert all(r.code is None for r in results), results
    return closed


def _cash_alert(shift_id: UUID, role: str = "manager", scope: str | None = None) -> Any:
    rows = _all("/v1/alerts", {"kind": "cash_difference"}, _as(role, scope))
    return next((a for a in rows if a["subject_id"] == str(shift_id)), None)


def _all(path: str, params: dict[str, str], headers: dict[str, str]) -> list[Any]:
    """Every page: the whole suite shares the mock's drawers."""
    rows: list[Any] = []
    cursor: str | None = None
    while True:
        asked = params | {"limit": "200"} | ({} if cursor is None else {"cursor": cursor})
        answer = client.get(path, params=asked, headers=headers)
        assert answer.status_code == 200, answer.text
        rows += answer.json()["items"]
        cursor = answer.json()["next_cursor"]
        if cursor is None:
            return rows


def test_the_reason_is_stored_and_read_back_with_the_close() -> None:
    shift = _closed(105000, 110000, REASON, dt.datetime.now(dt.UTC))
    shifts = _all("/v1/shifts", {"status": "closed"}, _as("manager"))
    kept = next(s for s in shifts if s["id"] == str(shift.id))
    assert kept["close"]["note"] == REASON


def test_a_short_drawer_is_an_alert_for_the_manager_with_its_reason() -> None:
    shift = _closed(105000, 110000, REASON, dt.datetime.now(dt.UTC))
    alert = _cash_alert(shift.id)
    assert alert is not None
    assert alert["title_es"] == "Caja de Beto: falta $50.00"
    assert alert["body_es"] == REASON
    assert alert["subject_kind"] == "shift" and alert["location_id"] == str(demo.LOC)
    assert alert["data"]["difference"] == -5000 and alert["data"]["note"] == REASON
    assert alert["data"]["staff_name"] == "Beto" and alert["data"]["counted_cash"] == 105000
    assert alert["data"]["business_date"] == shift.business_date.isoformat()
    assert alert["status"] == "open"


def test_an_over_drawer_without_a_reason_says_so() -> None:
    shift = _closed(112000, 110000, None, dt.datetime.now(dt.UTC))
    alert = _cash_alert(shift.id)
    assert alert is not None
    assert (alert["title_es"], alert["body_es"]) == ("Caja de Beto: sobra $20.00", "Sin motivo.")


def test_a_drawer_that_matches_or_closed_a_week_ago_is_no_alert() -> None:
    even = _closed(110000, 110000, None, dt.datetime.now(dt.UTC))
    old = _closed(100000, 110000, REASON, dt.datetime.now(dt.UTC) - WINDOW - dt.timedelta(hours=1))
    assert _cash_alert(even.id) is None and _cash_alert(old.id) is None


def test_only_who_reads_shifts_gets_it() -> None:
    shift = _closed(105000, 110000, REASON, dt.datetime.now(dt.UTC))
    for role in ("owner", "admin", "manager", "support"):
        assert _cash_alert(shift.id, role) is not None, role
    # the mock does not refuse them the list as the real API does (`alerts.read`), so no drawer
    for role in ("cashier", "waiter", "kitchen"):
        assert _cash_alert(shift.id, role) is None, role


def test_a_scoped_caller_sees_only_its_own_tablets_drawers() -> None:
    shift = _closed(105000, 110000, REASON, dt.datetime.now(dt.UTC))
    assert _cash_alert(shift.id, scope=str(uuid4())) is None
    assert _cash_alert(shift.id) is not None
