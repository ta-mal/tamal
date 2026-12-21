"""#1201: the quick notes and the seat strip a location turns on reach the POS devices in their next
pull, and the demo starts with the old behaviour (no notes of its own, seats off)."""

from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)


def test_the_demo_location_starts_with_seats_off_and_no_notes_of_its_own() -> None:
    here = client.get(f"/v1/locations/{demo.LOC}").json()
    assert here["quick_notes"] == [] and here["seats_enabled"] is False


def test_the_notes_and_the_seats_reach_the_devices_and_can_be_put_back() -> None:
    url = f"/v1/locations/{demo.LOC}"
    try:
        done = client.patch(
            url, json={"quick_notes": ["Sin queso", "Bien dorado"], "seats_enabled": True}
        )
        assert done.status_code == 200, done.text
        snap = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)}).json()
        assert snap["location"]["quick_notes"] == ["Sin queso", "Bien dorado"]
        assert snap["location"]["seats_enabled"] is True
        # The same note twice is refused, whatever its case.
        twice = client.patch(url, json={"quick_notes": ["Sin queso", "sin QUESO"]})
        assert twice.status_code == 422
    finally:
        client.patch(url, json={"quick_notes": [], "seats_enabled": False})
    assert client.get(url).json()["quick_notes"] == []
