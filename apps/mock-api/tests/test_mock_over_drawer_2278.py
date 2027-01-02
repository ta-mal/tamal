"""TM-2278 (proposed, recommended default "salida-aviso", waiter loop r156) in the mock: a Salida
of more than the drawer held is stored, never refused, and the corte marks it
(`ShiftReport.over_drawer_cash_outs`), as Retiro's drops are (#1656)."""

from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE
from tamal_pos_core import UNCHECKED

client = TestClient(app)


def test_a_salida_of_more_than_the_drawer_is_stored_and_marked_on_the_corte() -> None:
    # a drawer of its own, opened at 12:00 with $500.00
    shift = demo.OPEN_SHIFT.model_copy(
        update={
            "id": uuid4(),
            "opening_float": 50000,
            "opened_at": demo.at(12),
            "updated_at": demo.at(12),
            "received": [],
        }
    )
    typo = p.CashMovement(id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_out,
                          amount=90000, reason_code="supplies", created_at=demo.at(13),
                          created_by=demo.BETO, device_id=demo.DEVICE)  # fmt: skip
    request = PushRequest(
        device_id=demo.DEVICE,
        location_id=demo.LOC,
        sent_at=demo.at(13),
        shifts=as_json([shift]),
        cash_movements=as_json([typo]),
    )
    results = STATE.push(request, demo.at(13), device_id=demo.DEVICE, proof_keys=UNCHECKED)
    # never refused: the $900.00 left the drawer
    assert all(r.code is None for r in results), results

    answer = client.get(f"/v1/shifts/{shift.id}", headers={"authorization": "Bearer mock-manager"})
    assert answer.status_code == 200, answer.text
    report = p.ShiftReport.model_validate(answer.json())
    # $500.00 - $900.00 = -$400.00: the Salida alone took it below zero
    assert report.expected_cash == -40000
    assert report.over_drawer_cash_outs == [typo.id]
    assert [m.id for m in report.cash_movements] == [typo.id]
