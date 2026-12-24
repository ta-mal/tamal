"""TM-210: the mock's money lost comes from its own counts, waste and purchases."""

import datetime as dt
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_alerts import Room, room  # noqa: F401  (fixture)

from tamal_mock_api import demo
from tamal_mock_api.app import app

URL = "/v1/reports/losses"


def month(room: Room, start: str, end: str, **params: Any) -> Any:  # noqa: F811
    return room.ok("GET", URL, params={"start": start, "end": end, **params})


def lines(part: Any) -> list[tuple[str, str, int]]:
    return [(x["name"], x["qty"], x["value"]) for x in part["lines"]]


def test_the_demo_month_by_hand(room: Room) -> None:  # noqa: F811
    """December up to its first day, from the demo's own rows:

    - the count of 8:40 missed 2 kg of beef at $210.00 a kilo: $420.00;
    - 500 g of avocado at $89.00 a kilo ($44.50) and a beer at $18.00 were wasted: $62.50;
    - 10 kg of suadero went from $185.00 to $222.00 a kilo, exactly 20 %: 10 x $37.00 = $370.00,
      and none of it is in the other two.

    $420.00 + $62.50 + $370.00 = $852.50.
    """
    got = month(room, "2026-12-01", "2026-12-01")
    assert lines(got["shortage"]) == [("Bistec de res", "2000", 42000)]
    assert lines(got["waste"]) == [
        ("Aguacate Hass", "500", 4450), ("Cerveza Corona 355 ml", "1", 1800)]  # fmt: skip
    assert lines(got["price_rises"]) == [("Suadero", "10000", 37000)]
    assert got["price_rises"]["lines"][0]["counted_elsewhere_qty"] == "0"
    assert got["total"] == 85250


def test_november_has_its_count_and_october_none(room: Room) -> None:  # noqa: F811
    # 800 g of beef at $210.00 and 500 g of cheese at $140.00 a kilo: $168.00 + $70.00
    november = month(room, "2026-11-01", "2026-11-30")
    assert (november["total"], november["shortage"]["value"]) == (23800, 23800)
    october = month(room, "2026-10-01", "2026-10-31")
    assert (october["total"], october["shortage"]) == (None, None)
    assert october["uncounted_location_ids"] == [str(demo.LOC)]


def test_what_was_wasted_since_the_rise_is_counted_once(room: Room) -> None:  # noqa: F811
    until = str(dt.datetime.now(dt.UTC).date() + dt.timedelta(1))
    before = month(room, "2026-12-01", max(until, "2026-12-02"))
    suadero = str(demo.ING["suadero"])
    room.ok("POST", "/v1/inventory/waste", json={
        "location_id": str(demo.LOC), "subject_kind": "ingredient", "subject_id": suadero,
        "qty": "1000", "unit": "g", "reason_code": "expired"})  # fmt: skip
    after = month(room, "2026-12-01", max(until, "2026-12-02"))
    # a kilo at $222.00 in the waste, and its $37.00 off the rise
    assert after["waste"]["value"] - before["waste"]["value"] == 22200
    assert before["price_rises"]["value"] - after["price_rises"]["value"] == 3700
    (rise,) = after["price_rises"]["lines"]
    room.ok("POST", f"/v1/purchases/{rise['purchase_id']}/reverse")
    assert month(room, "2026-12-01", max(until, "2026-12-02"))["price_rises"]["lines"] == []


def test_two_rises_of_one_ingredient(room: Room) -> None:  # noqa: F811
    """The real API's case: 1,000 g at $0.15 and 1,000 g at $0.20 where it cost $0.10, and 1,000 g
    missing at $0.20. The second rise is all in the $200.00 missing; the first keeps its $50.00."""
    until = max(str(dt.datetime.now(dt.UTC).date() + dt.timedelta(1)), "2026-12-02")
    beef = room.ok(
        "POST", "/v1/ingredients", json={"name": "Res", "base_unit": "g", "unit_cost": "0.10"}
    )["id"]
    for paid in (15000, 20000):
        room.ok("POST", "/v1/inventory/receipts", json={
            "location_id": str(demo.LOC), "ingredient_id": beef, "qty": "1000", "unit": "g",
            "paid": paid, "includes_iva": False})  # fmt: skip
    room.count(beef, "1000")
    got = month(room, "2026-12-01", until)
    mine = [
        x
        for p in ("shortage", "price_rises")
        for x in got[p]["lines"]
        if x["ingredient_id"] == beef
    ]
    assert [x["value"] for x in mine] == [20000, 5000]


@pytest.mark.parametrize(
    ("params", "status"),
    [({"end": "2026-11-01"}, 422), ({"location_id": str(uuid4())}, 404)],
)
def test_what_is_refused(params: dict[str, str], status: int) -> None:
    api = TestClient(app)
    asked = {"start": "2026-12-01", "end": "2026-12-01", **params}
    assert api.get(URL, params=asked).status_code == status
