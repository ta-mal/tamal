"""#1884 (proposed, recommended default, waiter loop r63) in the mock: a person added with no PIN
reaches a tablet of the location with `pin` null (so the tablet can say they cannot sign in), a
person of another location never does, and no PIN value ever reaches the tablet (only a verifier
for who has one). The tablet's words come from this list; nothing here changes the contract."""

from uuid import uuid4

from fastapi.testclient import TestClient
from test_mock_personal_al_momento_1764 import LOC, MANAGER, Tablet, _give_up

from tamal_contracts import identity as i
from tamal_mock_api.app import app

client = TestClient(app)
DIGITS = "48151"


def _add_to(scope: dict[str, str], name: str, places: list[str], digits: str | None) -> i.Staff:
    body: dict[str, object] = {"display_name": name, "role": "waiter", "location_ids": places}
    if digits is not None:
        body["pin"] = digits
    made = client.post("/v1/staff", json=body, headers=MANAGER | scope)
    assert made.status_code == 201, made.text
    return i.Staff.model_validate(made.json())


def test_a_person_with_no_pin_reaches_the_tablet_flagged_and_nobody_else_does() -> None:
    tablet = Tablet(str(uuid4()))
    here = _add_to(tablet.scope, "Pepe", [LOC], None)
    with_pin = _add_to(tablet.scope, "Lupe", [LOC], DIGITS)
    elsewhere = _add_to(tablet.scope, "Otro", [str(uuid4())], None)
    try:
        raw = client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=tablet.headers)
        assert raw.status_code == 200, raw.text
        people = {s.display_name: s for s in tablet.snapshot().staff}
        assert people["Pepe"].pin is None and people["Pepe"].is_active
        assert people["Lupe"].pin is not None
        assert "Otro" not in people  # another location's person is never on this tablet
        assert DIGITS not in raw.text  # a verifier for Lupe, never her PIN
    finally:
        for person in (here, with_pin, elsewhere):
            _give_up(tablet.scope, person.id)
