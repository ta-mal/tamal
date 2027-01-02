"""TM-2153: `GET /v1/locations/{id}/device-clocks` lists the tablets whose clock was off (more than
the tolerance) at their latest push, with the person of their latest PIN session; a tablet leaves
the list when it pushes again with a right clock."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
URL = f"/v1/locations/{demo.LOC}/device-clocks"
JSON = {"content-type": "application/json"}


def _push(device: UUID, sent_at: dt.datetime, sessions: list[p.PinSession] | None = None) -> None:
    body = PushRequest(
        device_id=device,
        location_id=demo.LOC,
        sent_at=sent_at,
        pin_sessions=as_json(sessions or []),
    )
    answer = client.post("/v1/pos/sync/push", content=body.model_dump_json(), headers=JSON)
    assert answer.status_code == 200, answer.text


def _session(device: UUID, who: UUID, at: dt.datetime) -> p.PinSession:
    session_id = uuid4()
    message = pin.session_message(session_id, who, device, at)
    return p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=device,
        started_at=at,
        proof=pin.prove(b"k" * 32, message),
    )


def _mine(device: UUID) -> list[dict[str, Any]]:
    answer = client.get(URL)
    assert answer.status_code == 200, answer.text
    return [row for row in answer.json() if row["device_id"] == str(device)]


def test_a_tablet_27_hours_ahead_is_listed_until_it_pushes_with_a_right_clock() -> None:
    device = demo.DEVICE_2
    now = dt.datetime.now(dt.UTC)
    ahead = now + dt.timedelta(hours=27)
    _push(device, ahead, [_session(device, demo.ANA, ahead)])
    rows = _mine(device)
    assert len(rows) == 1
    clock = i.DeviceClock.model_validate(rows[0])
    assert clock.staff_id == demo.ANA
    assert clock.staff_name == "Ana"
    assert abs(clock.ahead_ms - 27 * 3_600_000) < 60_000
    assert clock.seen_at >= now
    name = next(
        d["name"] for d in client.get("/v1/devices").json()["items"] if d["id"] == str(device)
    )
    assert clock.device_name == name
    # a clock behind is listed too, negative
    _push(device, dt.datetime.now(dt.UTC) - dt.timedelta(hours=2))
    assert _mine(device)[0]["ahead_ms"] < -3_600_000
    # fixed: the next push is within the tolerance, so it leaves the list
    _push(device, dt.datetime.now(dt.UTC))
    assert _mine(device) == []


def test_the_list_is_sorted_by_name_then_id() -> None:
    now = dt.datetime.now(dt.UTC)
    for device in (demo.DEVICE, demo.DEVICE_2):
        _push(device, now + dt.timedelta(hours=1))
    rows = client.get(URL).json()
    assert [(r["device_name"], r["device_id"]) for r in rows] == sorted(
        (r["device_name"], r["device_id"]) for r in rows
    )
    for device in (demo.DEVICE, demo.DEVICE_2):
        _push(device, dt.datetime.now(dt.UTC))


def test_another_location_is_not_found_and_a_waiter_is_refused() -> None:
    other = client.get(f"/v1/locations/{uuid4()}/device-clocks")
    assert (other.status_code, other.json()["error"]["code"]) == (404, "not_found")
    waiter = client.get(URL, headers={"Authorization": "Bearer mock-waiter"})
    assert (waiter.status_code, waiter.json()["error"]["code"]) == (403, "forbidden")
    assert client.get(URL, headers={"Authorization": "Bearer mock-manager"}).status_code == 200
