"""#1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2) in the mock: the
report of a shift still open holds what its drawer should hold, so the cashier counting it never
gets it from the server. A device token names nobody: `GET /v1/pos/shifts/{id}/report` answers an
open shift `403`; `GET /v1/shifts/{id}` answers it only to someone who may reopen. A counted shift
is answered as before (the real API's `pos_report` and `orders_shifts`)."""

from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE
from tamal_pos_core import UNCHECKED

client = TestClient(app)


def _as(role: str) -> dict[str, str]:
    return {"authorization": f"Bearer mock-{role}"}


def _counted_shift() -> p.Shift:
    """A drawer of its own, opened at 12:00 with $1,000.00 and counted at 15:00."""
    shift = demo.OPEN_SHIFT.model_copy(
        update={"id": uuid4(), "opened_at": demo.at(12), "updated_at": demo.at(12), "received": []}
    )
    close = p.ShiftClose(at=demo.at(15), by=demo.BETO, counted_cash=100000,
                         expected_cash=100000, difference=0)  # fmt: skip
    closed = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": demo.at(15)}
    )
    for doc, at in ((shift, demo.at(12)), (closed, demo.at(15))):
        request = PushRequest(
            device_id=demo.DEVICE, location_id=demo.LOC, sent_at=at, shifts=as_json([doc])
        )
        results = STATE.push(request, at, device_id=demo.DEVICE, proof_keys=UNCHECKED)
        assert all(r.code is None for r in results), results
    return closed


def test_a_device_never_reads_an_open_shifts_report() -> None:
    answer = client.get(f"/v1/pos/shifts/{demo.SHIFT}/report")
    assert answer.status_code == 403, answer.text
    assert answer.json()["error"]["code"] == "forbidden"
    assert "expected_cash" not in answer.text


def test_only_someone_who_may_reopen_reads_an_open_shifts_report() -> None:
    path = f"/v1/shifts/{demo.SHIFT}"
    for role in ("owner", "admin", "manager"):
        assert client.get(path, headers=_as(role)).status_code == 200, role
    # support reads reports, but may not reopen: an open drawer is not theirs either
    assert client.get(path, headers=_as("support")).status_code == 403
    assert client.get(path, headers=_as("cashier")).status_code == 403


def test_a_counted_shift_is_read_by_the_device_and_the_office_alike() -> None:
    shift = _counted_shift()
    on_the_device = client.get(f"/v1/pos/shifts/{shift.id}/report")
    assert on_the_device.status_code == 200, on_the_device.text
    body = on_the_device.json()
    # counted: what the drawer should have held is no secret, beside what was counted
    assert body["counted_cash"] == 100000 and body["expected_cash"] > 0
    from_the_office = client.get(f"/v1/shifts/{shift.id}", headers=_as("support"))
    assert from_the_office.status_code == 200 and from_the_office.json() == on_the_device.json()
