"""Contract v0.10 in the mock (#377, #380): the snapshot carries the closed shifts its orders'
payments name, so a tablet that starts in the middle of a shift lists no false stray; the
report carries `after_close`."""

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE, PosState

client = TestClient(app)


def test_the_snapshot_carries_the_closed_shifts_its_payments_name() -> None:
    state = PosState()
    held = state.open_orders() + state.shift_orders()
    named = {pay.shift_id for o in held for pay in o.payments}
    expected = sorted(
        (
            s
            for _, s in state.shifts.values()
            if s.id in named and s.status is not p.ShiftStatus.open
        ),
        key=lambda s: s.id,
    )
    assert state.payment_shifts() == expected
    answer = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)})
    assert answer.status_code == 200, answer.text
    assert "payment_shifts" in answer.json()
    snap = PosSnapshot.model_validate(answer.json())
    assert snap.payment_shifts == STATE.payment_shifts()


def test_the_report_route_carries_after_close() -> None:
    answer = client.get(f"/v1/shifts/{demo.SHIFT}")
    assert answer.status_code == 200, answer.text
    assert "after_close" in answer.json()
    assert p.ShiftReport.model_validate(answer.json()) == STATE.shift_report(demo.SHIFT)
