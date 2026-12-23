"""#1452: the card terminals made through the finance API are the ones a device's POS settings
list, in the snapshot and in the next pull, and the finance list shows them too."""

from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
OWNER = {"Authorization": "Bearer mock-owner"}


def _make(name: str) -> str:
    made = client.post(
        "/v1/finance/card-terminals",
        headers=OWNER,
        json={
            "location_id": str(demo.LOC),
            "name": name,
            "fee_pct": "3.6",
            "starts_on": "2026-12-01",
        },
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


def test_a_terminal_made_in_finance_is_in_the_pos_settings_and_the_finance_list() -> None:
    before = STATE.seq
    name = f"Terminal {uuid4().hex[:6]}"
    made = _make(name)
    try:
        listed = client.get("/v1/finance/card-terminals").json()["items"]
        assert made in {t["id"] for t in listed}
        names = {t.id: t.name for t in STATE.pos_settings().card_terminals}
        assert names[UUID(made)] == name
        # A tablet that already paired learns of it in its next pull of settings.
        pulled = STATE.pull(str(before), 500)
        assert pulled.changes.settings is not None
        assert made in {str(t.id) for t in pulled.changes.settings.card_terminals}
    finally:
        # The mock is shared by the other tests of the run: leave it as it was found.
        STATE.card_terminals = [t for t in STATE.card_terminals if str(t.id) != made]
