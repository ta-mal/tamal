"""TM-717: the mock says what the real API says about a person's PIN after a change. Adding a place
to a person with a PIN, or bringing a deactivated person back, clears the PIN (`has_pin` false);
removing a place or renaming keeps it."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)


def _patch(person: object, body: dict[str, object]) -> dict[str, object]:
    answer = client.patch(f"/v1/staff/{demo.ANA}", json=body)
    assert answer.status_code == 200, answer.text
    read: dict[str, object] = answer.json()
    return read


def test_adding_a_place_to_a_person_with_a_pin_clears_the_pin() -> None:
    assert next(p for p in demo.STAFF if p.id == demo.ANA).has_pin is True
    changed = _patch(demo.ANA, {"location_ids": [str(demo.LOC), str(uuid4())]})
    assert changed["has_pin"] is False


def test_a_rename_or_the_same_places_keep_the_pin() -> None:
    assert _patch(demo.ANA, {"display_name": "Ana María"})["has_pin"] is True
    assert _patch(demo.ANA, {"location_ids": [str(demo.LOC)]})["has_pin"] is True


def test_bringing_a_deactivated_person_back_clears_the_pin(monkeypatch: pytest.MonkeyPatch) -> None:
    gone = next(p for p in demo.STAFF if p.id == demo.ANA).model_copy(update={"is_active": False})
    monkeypatch.setattr(demo, "STAFF", [gone])
    assert gone.has_pin is True
    assert _patch(demo.ANA, {"is_active": True})["has_pin"] is False
    # an active person with a PIN is not touched by is_active true again
    monkeypatch.setattr(demo, "STAFF", [gone.model_copy(update={"is_active": True})])
    assert _patch(demo.ANA, {"is_active": True})["has_pin"] is True
