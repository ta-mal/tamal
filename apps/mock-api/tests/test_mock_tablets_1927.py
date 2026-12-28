"""#1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77) in the mock: at closing a
manager asks "¿todo al día?" of every tablet of the location (`GET /v1/locations/{id}/tablets`).
Only someone who may reopen is told, in a PIN session or with an account; a cashier, a waiter, a
cook or support gets `403`. Each row: the device's name, whether the server heard from it lately,
when, and what its latest pull said it had not sent. Never a token or an id."""

import datetime as dt
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse, StaffSession
from tamal_contracts.sync import PosSnapshot
from tamal_contracts.tablets import TabletStatusList
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.routes_qr_pay import DEMO_TABLE_TOKEN

client = TestClient(app)
LOC = str(demo.LOC)
PATH = f"/v1/locations/{LOC}/tablets"


def _pair(name: str, scope: str) -> PairResponse:
    made = client.post(
        "/v1/devices/pairing-codes",
        json={"location_id": LOC, "device_name": name},
        headers={"x-mock-scope": scope},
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
    return PairResponse.model_validate(paired.json())


def _device(pairing: PairResponse, scope: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {pairing.device_token}", "x-mock-scope": scope}


def _pull(pairing: PairResponse, scope: str, waiting: int) -> None:
    snap = client.get(
        "/v1/pos/snapshot", params={"location_id": LOC}, headers=_device(pairing, scope)
    )
    assert snap.status_code == 200, snap.text
    cursor = PosSnapshot.model_validate(snap.json()).cursor
    pulled = client.get(
        "/v1/pos/sync/pull",
        params={"location_id": LOC, "cursor": cursor, "outbox_count": waiting},
        headers=_device(pairing, scope),
    )
    assert pulled.status_code == 200, pulled.text


def _pin_token(pairing: PairResponse, scope: str, who: UUID) -> str:
    device = _device(pairing, scope)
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


def test_a_manager_sees_each_tablet_of_her_location_with_what_it_has_not_sent() -> None:
    scope = str(uuid4())
    caja, terraza = _pair("Caja", scope), _pair("Terraza", scope)
    _pull(caja, scope, 0)
    _pull(terraza, scope, 2)
    answer = client.get(
        PATH,
        headers={
            "Authorization": f"Bearer {_pin_token(caja, scope, demo.MARISOL)}",
            "x-mock-scope": scope,
        },
    )
    assert answer.status_code == 200, answer.text
    body = TabletStatusList.model_validate(answer.json())
    assert body.location_id == demo.LOC
    rows = {r.name: r for r in body.items}
    assert set(rows) == {"Caja", "Terraza"}  # this scope's tablets alone
    assert rows["Caja"].this_device and not rows["Terraza"].this_device
    assert rows["Caja"].unsent == 0 and rows["Terraza"].unsent == 2
    assert rows["Caja"].connected and rows["Terraza"].connected
    assert rows["Terraza"].last_seen_at is not None


def test_no_token_or_id_is_in_the_answer() -> None:
    scope = str(uuid4())
    caja = _pair("Caja", scope)
    _pull(caja, scope, 0)
    token = _pin_token(caja, scope, demo.MARISOL)
    answer = client.get(PATH, headers={"Authorization": f"Bearer {token}", "x-mock-scope": scope})
    assert answer.status_code == 200, answer.text
    assert set(answer.json()) == {"location_id", "server_time", "connected_within_seconds", "items"}
    assert {k for row in answer.json()["items"] for k in row} == {
        "name",
        "this_device",
        "connected",
        "last_seen_at",
        "unsent",
    }
    for secret in (
        caja.device_token,
        caja.verifier_key_b64,
        str(caja.device.id),
        caja.device.folio_prefix,
        token,
    ):
        assert secret not in answer.text


def test_a_cashier_a_waiter_or_a_cook_in_a_pin_session_is_refused() -> None:
    scope = str(uuid4())
    caja = _pair("Caja", scope)
    for who in (demo.BETO, demo.ANA, demo.CHUY):
        answer = client.get(
            PATH,
            headers={
                "Authorization": f"Bearer {_pin_token(caja, scope, who)}",
                "x-mock-scope": scope,
            },
        )
        assert answer.status_code == 403, (who, answer.text)
        assert answer.json()["error"]["code"] == "forbidden"
        assert "Caja" not in answer.text


def test_only_an_account_that_may_reopen_is_told() -> None:
    for role in ("owner", "admin", "manager"):
        assert client.get(PATH, headers={"Authorization": f"Bearer mock-{role}"}).status_code == 200
    for role in ("cashier", "waiter", "kitchen", "support"):
        answer = client.get(PATH, headers={"Authorization": f"Bearer mock-{role}"})
        assert answer.status_code == 403, role


def test_a_refused_caller_learns_nothing_of_the_location_and_a_holder_gets_404_elsewhere() -> None:
    other = f"/v1/locations/{uuid4()}/tablets"
    assert client.get(other, headers={"Authorization": "Bearer mock-cashier"}).status_code == 403
    assert client.get(other, headers={"Authorization": "Bearer mock-manager"}).status_code == 404


def test_a_push_empties_the_report_until_the_next_pull() -> None:
    scope = str(uuid4())
    caja = _pair("Caja", scope)
    token = _pin_token(caja, scope, demo.MARISOL)
    manager = {"Authorization": f"Bearer {token}", "x-mock-scope": scope}

    def unsent() -> int | None:
        answer = client.get(PATH, headers=manager)
        return TabletStatusList.model_validate(answer.json()).items[0].unsent

    _pull(caja, scope, 2)
    assert unsent() == 2
    pushed = client.post(
        "/v1/pos/sync/push",
        json={
            "device_id": str(caja.device.id),
            "location_id": LOC,
            "sent_at": dt.datetime.now(dt.UTC).isoformat(),
        },
        headers=_device(caja, scope),
    )
    assert pushed.status_code == 200, pushed.text
    assert unsent() is None
    _pull(caja, scope, 0)
    assert unsent() == 0


def test_a_paired_tablets_report_leaves_the_mocks_guest_gate_alone() -> None:
    """Mock only: browser tests share one mock, so only the demo device closes its gate."""
    scope = str(uuid4())
    _pull(_pair("Caja", scope), scope, 3)
    shown = client.get("/v1/guest/bill", headers={"Tamal-Table-Token": DEMO_TABLE_TOKEN})
    assert shown.status_code == 200, shown.text
    assert shown.json()["fresh"] is True


def test_an_unpaired_tablet_is_left_out() -> None:
    scope = str(uuid4())
    caja, vieja = _pair("Caja", scope), _pair("Vieja", scope)
    _pull(vieja, scope, 1)
    revoked = client.delete(f"/v1/devices/{vieja.device.id}")
    assert revoked.status_code == 204, revoked.text
    answer = client.get(
        PATH,
        headers={
            "Authorization": f"Bearer {_pin_token(caja, scope, demo.MARISOL)}",
            "x-mock-scope": scope,
        },
    )
    assert [r.name for r in TabletStatusList.model_validate(answer.json()).items] == ["Caja"]
