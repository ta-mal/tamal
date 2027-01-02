"""TM-212: the mock's alerts come from its own stock, prices, counts and dish costs, and keep what was seen."""

# ruff: noqa: E501

from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app


class Room:
    """A storeroom of the test's own."""

    def __init__(self) -> None:
        self.api = TestClient(app, headers={"X-Mock-Scope": str(uuid4()), "X-Mock-Role": "owner"})

    def ok(self, method: str, url: str, **kw: Any) -> Any:
        got = self.api.request(method, url, **kw)
        assert got.status_code < 300, got.text
        return got.json() if got.content else None

    def alerts(self, **params: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = self.ok("GET", "/v1/alerts", params=params)["items"]
        return items

    def about(self, kind: str, id: Any = None) -> dict[str, Any] | None:
        return next((a for a in self.alerts(kind=kind) if id in (None, a["subject_id"])), None)

    def see(self, alert: dict[str, Any] | None) -> None:
        assert alert is not None
        assert self.ok("POST", f"/v1/alerts/{alert['id']}/ack", json={})["status"] == "acknowledged"

    def cost(self, id: Any, cost: str) -> None:
        self.ok("PATCH", f"/v1/ingredients/{id}", json={"unit_cost": cost})

    def count(self, id: Any, qty: str) -> str:
        body = {"location_id": str(demo.LOC), "lines": [
            {"ingredient_id": str(id), "entries": [{"qty": qty, "unit": "g"}]}]}  # fmt: skip
        return str(self.ok("POST", "/v1/inventory/quick-counts", json=body)["id"])


@pytest.fixture
def room() -> Room:
    return Room()


BEEF, AVOCADO = demo.ING["bistec"], demo.ING["aguacate"]


def test_the_demo_has_one_of_each_and_the_dashboard_counts_the_open(room: Room) -> None:
    rows = room.alerts()
    assert {a["kind"] for a in rows} == {
        "low_stock",
        "price_increase",
        "inventory_variance",
        "margin_breach",
    }
    day = {"start": "2026-12-01", "end": "2026-12-01"}
    assert room.ok("GET", "/v1/reports/dashboard", params=day)["open_alerts"] == len(rows)
    room.see(rows[0])
    assert len(room.alerts(status="open")) == len(rows) - 1
    assert room.ok("GET", "/v1/reports/dashboard", params=day)["open_alerts"] == len(rows) - 1
    room.ok("DELETE", f"/v1/alerts/{rows[0]['id']}/ack")
    assert len(room.alerts(status="open")) == len(rows)


def test_a_price_is_seen_worse_better_and_new(room: Room) -> None:
    room.cost(BEEF, "0.10")
    room.cost(BEEF, "0.1199")
    assert room.about("price_increase", str(BEEF)) is None
    room.cost(BEEF, "0.10")
    room.cost(BEEF, "0.12")
    first = room.about("price_increase", str(BEEF))
    room.see(first)
    room.cost(BEEF, "0.13")
    worse = room.about("price_increase", str(BEEF))
    assert worse and first and (worse["id"], worse["status"]) == (first["id"], "open")
    assert (worse["data"]["old_unit_price"], worse["data"]["change_pct"]) == ("0.1", "30")
    assert "Tacos de bistec (orden de 3)" in [d["name"] for d in worse["data"]["dishes"]]
    room.cost(BEEF, "0.11")
    assert room.about("price_increase", str(BEEF)) is None


def test_what_got_worse_on_the_way_stays_open_and_support_marks_nothing(room: Room) -> None:
    room.cost(BEEF, "0.10")
    room.cost(BEEF, "0.13")
    shown = room.about("price_increase", str(BEEF))
    assert shown and shown["level"] == "130"
    room.cost(BEEF, "0.30")
    room.alerts()
    url = f"/v1/alerts/{shown['id']}/ack"
    left = room.ok("POST", url, json={"level": shown["level"]})
    assert (left["status"], left["data"]["new_unit_price"]) == ("open", "0.3")
    assert room.ok("POST", url, json={"level": left["level"]})["status"] == "acknowledged"
    support = {"Authorization": "Bearer mock-support"}
    assert room.api.get("/v1/alerts", headers=support).status_code == 200
    assert room.api.post(url, headers=support, json={}).status_code == 403
    assert room.api.delete(url, headers=support).status_code == 403


def test_a_low_stock_names_the_dishes_that_use_the_ingredient(room: Room) -> None:
    """TM-2289: the alert sheet lists them and offers to take them off sale."""
    low = room.about("low_stock", str(AVOCADO))
    assert low is not None
    names = [d["name"] for d in low["data"]["dishes"]]
    # by recipe, not by what a description says: the guacamole has no avocado in its recipe here
    assert names == ["Torta de pastor"]
    assert names == sorted(names)
    assert all(set(d) == {"menu_item_id", "name"} for d in low["data"]["dishes"])
    # every low stock carries the list (empty when no dish uses it), never a missing key
    assert all(isinstance(a["data"]["dishes"], list) for a in room.alerts(kind="low_stock"))


def test_a_low_stock_comes_back_when_it_runs_out_and_a_count_replaces_the_one_before(
    room: Room,
) -> None:
    before = room.about("inventory_variance")
    room.see(before)
    room.see(room.about("low_stock", str(AVOCADO)))
    room.count(AVOCADO, "100")
    low = room.about("low_stock", str(AVOCADO))
    assert low and (low["status"], low["data"]["on_hand"]) == ("acknowledged", "100")
    id = room.count(AVOCADO, "0")
    low = room.about("low_stock", str(AVOCADO))
    assert low and low["status"] == "open"
    rows = {a["subject_id"]: a["status"] for a in room.alerts(kind="inventory_variance")}
    # the beef of the count before was not counted again
    assert before and rows == {before["subject_id"]: "acknowledged", id: "open"}
    room.ok("DELETE", f"/v1/inventory/counts/{id}")
    assert id not in {a["subject_id"] for a in room.alerts(kind="inventory_variance")}
