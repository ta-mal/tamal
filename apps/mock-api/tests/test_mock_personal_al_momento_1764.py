"""#1764 ("personal-al-momento", proposed, recommended default; waiter loop r37) in the mock: a
person a manager adds in Personal reaches the tablets with the next pull, with a PIN verifier made
for the device that pulls and nothing more of the PIN; one given up (dado de baja) leaves them
with the next pull and the server refuses them at once: no PIN-session token, and a token they
had stops working. People a test adds live in its `X-Mock-Scope`."""

import datetime as dt
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.permissions import Role
from tamal_contracts.sync import PosSnapshot, PullResponse
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
LOC = str(demo.LOC)
MANAGER = {"Authorization": "Bearer mock-manager"}


class Tablet:
    """A tablet of its own, paired in one scope."""

    def __init__(self, scope: str) -> None:
        self.scope = {"x-mock-scope": scope}
        made = client.post(
            "/v1/devices/pairing-codes",
            json={"location_id": LOC, "device_name": "Mesas"},
            headers=MANAGER | self.scope,
        )
        assert made.status_code == 201, made.text
        paired = client.post(
            "/v1/devices/pair",
            json={
                "code": made.json()["code"],
                "device_id": str(uuid4()),
                "platform": "web",
                "app_version": "0.1.0",
                "retry_secret": "r" * 42 + "w",
            },
            headers=self.scope,
        )
        assert paired.status_code == 201, paired.text
        self.pairing = i.PairResponse.model_validate(paired.json())
        self.headers = {"Authorization": f"Bearer {self.pairing.device_token}"} | self.scope

    def snapshot(self) -> PosSnapshot:
        answer = client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=self.headers)
        assert answer.status_code == 200, answer.text
        return PosSnapshot.model_validate(answer.json())

    def pull(self, cursor: str) -> PullResponse:
        answer = client.get(
            "/v1/pos/sync/pull",
            params={"location_id": LOC, "cursor": cursor, "limit": 500},
            headers=self.headers,
        )
        assert answer.status_code == 200, answer.text
        return PullResponse.model_validate(answer.json())

    def session(self, verifier: i.PinVerifier, who: UUID, digits: str) -> p.PinSession:
        """The PIN session the tablet writes when `digits` is typed for `who`."""
        key = pin.check_pin(verifier, pin.unb64(self.pairing.verifier_key_b64), digits)
        assert key is not None
        session_id, when = uuid4(), dt.datetime.now(dt.UTC)
        return p.PinSession(
            id=session_id,
            staff_id=who,
            device_id=self.pairing.device.id,
            started_at=when,
            proof=pin.prove(
                key, pin.session_message(session_id, who, self.pairing.device.id, when)
            ),
        )

    def start(self, session: p.PinSession) -> int | str:
        answer = client.post(
            "/v1/pos/sessions",
            content=session.model_dump_json(),
            headers=self.headers | {"content-type": "application/json"},
        )
        if answer.status_code != 201:
            return answer.status_code
        return i.StaffSession.model_validate(answer.json()).token


def _add(scope: dict[str, str], name: str, digits: str | None = "5555") -> i.Staff:
    body: dict[str, object] = {"display_name": name, "role": "waiter", "location_ids": [LOC]}
    if digits is not None:
        body["pin"] = digits
    made = client.post("/v1/staff", json=body, headers=MANAGER | scope)
    assert made.status_code == 201, made.text
    return i.Staff.model_validate(made.json())


def _give_up(scope: dict[str, str], who: UUID) -> None:
    gone = client.delete(f"/v1/staff/{who}", headers=MANAGER | scope)
    assert gone.status_code == 204, gone.text


def test_a_person_added_in_personal_reaches_the_tablet_with_its_next_pull() -> None:
    tablet = Tablet(str(uuid4()))
    before = tablet.snapshot()
    assert "Pepe" not in {s.display_name for s in before.staff}
    pepe = _add(tablet.scope, "Pepe")
    pulled = tablet.pull(before.cursor)
    assert [s.id for s in pulled.changes.staff.upserts] == [pepe.id]
    assert pulled.changes.staff.deleted_ids == []
    came = pulled.changes.staff.upserts[0]
    assert (came.display_name, came.role, came.is_active) == ("Pepe", Role.waiter, True)
    assert came.pin is not None and came.pin.digits == 4
    # and a later download lists him too, after the demo's people
    assert [s.display_name for s in tablet.snapshot().staff][-1] == "Pepe"
    # nothing new after that: the pull from its own cursor carries no staff
    assert tablet.pull(pulled.cursor).changes.staff.upserts == []


def test_the_new_person_signs_in_with_the_pin_the_manager_typed() -> None:
    tablet = Tablet(str(uuid4()))
    pepe = _add(tablet.scope, "Pepe", "4826")
    verifier = next(s.pin for s in tablet.snapshot().staff if s.id == pepe.id)
    assert verifier is not None
    assert pin.check_pin(verifier, pin.unb64(tablet.pairing.verifier_key_b64), "1111") is None
    token = tablet.start(tablet.session(verifier, pepe.id, "4826"))
    assert isinstance(token, str)
    me = client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200, me.text
    assert me.json()["staff_id"] == str(pepe.id)


def test_a_person_given_up_leaves_the_tablet_and_the_server_refuses_them_at_once() -> None:
    tablet = Tablet(str(uuid4()))
    pepe = _add(tablet.scope, "Pepe")
    snap = tablet.snapshot()
    verifier = next(s.pin for s in snap.staff if s.id == pepe.id)
    assert verifier is not None
    token = tablet.start(tablet.session(verifier, pepe.id, "5555"))
    assert isinstance(token, str)
    _give_up(tablet.scope, pepe.id)
    pulled = tablet.pull(snap.cursor)
    assert pulled.changes.staff.deleted_ids == [pepe.id]
    assert pulled.changes.staff.upserts == []
    assert pepe.id not in {s.id for s in tablet.snapshot().staff}
    # the tablet's old copy of his verifier opens nothing on the server
    assert tablet.start(tablet.session(verifier, pepe.id, "5555")) == 401
    # and the token he had stops working
    me = client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 401, me.text
    # Personal lists him among the people given up
    listed = client.get(
        "/v1/staff", params={"include_inactive": True}, headers=MANAGER | tablet.scope
    )
    row = next(s for s in listed.json()["items"] if s["id"] == str(pepe.id))
    assert row["is_active"] is False


def test_an_edit_reaches_the_tablet_and_a_new_pin_replaces_the_old() -> None:
    tablet = Tablet(str(uuid4()))
    pepe = _add(tablet.scope, "Pepe", None)
    snap = tablet.snapshot()
    # without a PIN he is on the list with no verifier (the tablet's picker leaves him out)
    assert next(s for s in snap.staff if s.id == pepe.id).pin is None
    set_pin = client.put(
        f"/v1/staff/{pepe.id}/pin", json={"pin": "7391"}, headers=MANAGER | tablet.scope
    )
    assert set_pin.status_code == 204, set_pin.text
    renamed = client.patch(
        f"/v1/staff/{pepe.id}", json={"display_name": "José"}, headers=MANAGER | tablet.scope
    )
    assert renamed.status_code == 200, renamed.text
    came = tablet.pull(snap.cursor).changes.staff.upserts
    assert [(s.display_name, s.pin is not None) for s in came] == [("José", True)]
    verifier = came[0].pin
    assert verifier is not None
    assert isinstance(tablet.start(tablet.session(verifier, pepe.id, "7391")), str)


def test_people_a_test_adds_stay_in_its_scope() -> None:
    mine, other = Tablet(str(uuid4())), Tablet(str(uuid4()))
    before = other.snapshot()
    pepe = _add(mine.scope, "Pepe")
    assert pepe.id not in {s.id for s in other.snapshot().staff}
    assert other.pull(before.cursor).changes.staff.upserts == []
    listed = client.get("/v1/staff", headers=MANAGER | other.scope).json()["items"]
    assert str(pepe.id) not in {s["id"] for s in listed}
    # the demo's four are in every scope
    assert {demo.MARISOL, demo.BETO, demo.ANA, demo.CHUY} <= {s.id for s in other.snapshot().staff}


def test_no_more_of_a_pin_reaches_a_tablet_than_its_own_verifier() -> None:
    scope = str(uuid4())
    one, two = Tablet(scope), Tablet(scope)
    snap = one.snapshot()
    pepe = _add(one.scope, "Pepe")
    # what Personal answers never carries the PIN
    assert "pin" not in client.get(f"/v1/staff/{pepe.id}", headers=MANAGER | one.scope).json()
    pulled = one.pull(snap.cursor).changes.staff.upserts[0]
    # the pull carries exactly what the download carries, field for field
    downloaded = next(s for s in one.snapshot().staff if s.id == pepe.id)
    assert pulled == downloaded
    assert set(pulled.model_dump()) == {
        "id",
        "display_name",
        "role",
        "permissions",
        "is_active",
        "pin",
    }
    assert pulled.pin is not None
    assert set(pulled.pin.model_dump()) == {"algo", "digits", "iterations", "salt_b64", "hash_b64"}
    # a verifier is made for one tablet: another tablet's copy is not the same
    other = next(s.pin for s in two.snapshot().staff if s.id == pepe.id)
    assert other is not None and other.hash_b64 != pulled.pin.hash_b64
    assert pin.check_pin(pulled.pin, pin.unb64(two.pairing.verifier_key_b64), "5555") is None


def test_the_demo_people_stay_as_they_are() -> None:
    scope = {"x-mock-scope": str(uuid4())}
    gone = client.delete(f"/v1/staff/{demo.ANA}", headers=MANAGER | scope)
    assert gone.status_code == 204
    assert demo.ANA in {s.id for s in Tablet(scope["x-mock-scope"]).snapshot().staff}


def test_reading_a_scope_that_added_nobody_keeps_nothing() -> None:
    # A header value is anything a caller sends: reading it must not grow the mock's memory.
    scope = str(uuid4())
    listed = client.get("/v1/staff", headers=MANAGER | {"x-mock-scope": scope})
    assert listed.status_code == 200
    Tablet(scope).snapshot()
    assert scope not in STATE.roster._scopes
