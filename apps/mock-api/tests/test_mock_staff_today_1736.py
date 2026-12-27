"""#1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33) in the mock: who works
today (`GET /v1/locations/{id}/staff-today`), for a manager's Caja ("Hoy trabajan: Ana, Beto,
Chuy"). The server decides who is told: only someone who may reopen, in a PIN session or with an
account; a cashier, a waiter or support gets `403`. The list is who typed a PIN on a device of the
location today, first in first. An open shift's figures stay `pos.reopen`'s alone."""

import datetime as dt
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse, StaffSession, StaffTodayList
from tamal_contracts.sync import PosSnapshot
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
PATH = f"/v1/locations/{LOC}/staff-today"


def _pin_token(who: UUID) -> str:
    """Pair a tablet of its own, type the person's PIN on it, trade the session for a token."""
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": "Caja"}
    )
    assert made.status_code == 201, made.text
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": made.json()["code"],
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "r" * 42 + "w",
        },
    )
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    device = {"Authorization": f"Bearer {pairing.device_token}"}
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=device).json()
    )
    verifier = next(s.pin for s in snap.staff if s.id == who)
    assert verifier is not None
    key = pin.check_pin(verifier, pin.unb64(pairing.verifier_key_b64), demo.PINS[who])
    assert key is not None
    session_id, when = uuid4(), dt.datetime.now(dt.UTC)
    session = p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=pairing.device.id,
        started_at=when,
        proof=pin.prove(key, pin.session_message(session_id, who, pairing.device.id, when)),
    )
    started = client.post(
        "/v1/pos/sessions",
        content=session.model_dump_json(),
        headers=device | {"content-type": "application/json"},
    )
    assert started.status_code == 201, started.text
    return StaffSession.model_validate(started.json()).token


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_a_manager_in_a_pin_session_is_told_who_typed_a_pin_today() -> None:
    _pin_token(demo.BETO)
    _pin_token(demo.ANA)
    answer = client.get(PATH, headers=_bearer(_pin_token(demo.MARISOL)))
    assert answer.status_code == 200, answer.text
    body = StaffTodayList.model_validate(answer.json())
    assert body.location_id == demo.LOC
    names = [person.display_name for person in body.items]
    # the order is pos-core's (`test_staff_today_1736`); earlier tests may have signed in first
    assert {"Beto", "Ana", "Marisol"} <= set(names)
    assert len(names) == len(set(names))  # each person once
    assert sorted(body.items, key=lambda x: x.since) == body.items
    # people, never money
    assert set(answer.json()) == {"location_id", "business_date", "items"}
    assert {k for row in answer.json()["items"] for k in row} == {
        "staff_id",
        "display_name",
        "role",
        "since",
    }


def test_a_cashier_a_waiter_or_a_cook_in_a_pin_session_is_refused() -> None:
    for who in (demo.BETO, demo.ANA, demo.CHUY):
        answer = client.get(PATH, headers=_bearer(_pin_token(who)))
        assert answer.status_code == 403, (who, answer.text)
        assert answer.json()["error"]["code"] == "forbidden"
        assert "display_name" not in answer.text


def test_only_an_account_that_may_reopen_is_told() -> None:
    for role in ("owner", "admin", "manager"):
        assert client.get(PATH, headers=_bearer(f"mock-{role}")).status_code == 200, role
    for role in ("cashier", "waiter", "kitchen", "support"):
        answer = client.get(PATH, headers=_bearer(f"mock-{role}"))
        assert answer.status_code == 403, role


def test_a_refused_caller_learns_nothing_of_the_location_and_a_holder_gets_404_elsewhere() -> None:
    other = f"/v1/locations/{uuid4()}/staff-today"
    assert client.get(other, headers=_bearer("mock-cashier")).status_code == 403
    assert client.get(other, headers=_bearer("mock-manager")).status_code == 404


def test_an_open_shifts_figures_stay_with_who_may_reopen() -> None:
    path = f"/v1/shifts/{demo.SHIFT}"
    assert client.get(path, headers=_bearer("mock-manager")).status_code == 200
    for role in ("cashier", "support"):
        assert client.get(path, headers=_bearer(f"mock-{role}")).status_code == 403, role
    open_report = client.get(f"/v1/pos/shifts/{demo.SHIFT}/report")
    assert open_report.status_code == 403
