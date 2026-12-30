"""TM-208: the counts and what each one found, on the real API, in a tenant of the tests' own.

The difference of an ingredient is the sum of its count's movements in the ledger, so it equals the
income statement's shortage and moves with it when a sale from before the count arrives later.
"""

import datetime as dt
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (fixtures)
from menu_rig import error
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db
COUNTS = "/v1/inventory/counts"


class Books:
    def __init__(self, w: World) -> None:
        self.w = w

    def call(self, method: str, url: str, who: Any = None, **kw: Any) -> Any:
        return self.w.api.request(method, url, headers=self.w.as_(who or self.w.mine), **kw)

    def ok(self, method: str, url: str, status: int = 200, **kw: Any) -> Any:
        answer = self.call(method, url, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def ingredient(
        self, name: str, cost: str | None = "0.10", have: str = "0", **extra: Any
    ) -> str:
        made = self.ok("POST", "/v1/ingredients", 201, json={
            "name": name, "base_unit": "g", "unit_cost": cost, **extra})["id"]  # fmt: skip
        if have != "0":
            self.ok("POST", "/v1/inventory/adjustments", 201, json={
                "location_id": str(self.w.loc), "kind": "opening_balance",
                "lines": [{"ingredient_id": made, "qty": have, "unit": "g"}]})  # fmt: skip
        return str(made)

    def count(self, *lines: tuple[str, str], loc: UUID | None = None) -> str:
        return str(self.ok("POST", "/v1/inventory/quick-counts", 201, json={
            "location_id": str(loc or self.w.loc), "lines": [
                {"ingredient_id": i, "entries": [{"qty": q, "unit": "g"}]} for i, q in lines],
        })["id"])  # fmt: skip

    def move(self, ing: str, kind: str, qty: str, at: dt.datetime) -> None:
        """What the depletion job writes for a sale that had not arrived."""
        self.w.admin.execute(
            "insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind,"
            " qty_delta, unit_cost, value, occurred_at, business_date, source_type, source_id,"
            " source_line_id) values (%s, %s, %s, %s::app.stock_movement_kind, %s, 0.1,"
            " round(%s * 10), %s, current_date, 'order_line', %s, %s)",
            (self.w.mine.tenant, self.w.loc, UUID(ing), kind, qty, Decimal(qty), at, uuid4(),
             uuid4()),
        )  # fmt: skip

    def variance(self, id: str) -> Any:
        return self.ok("GET", f"{COUNTS}/{id}/variance")

    def line(self, id: str, ing: str) -> Any:
        return next(x for x in self.variance(id)["lines"] if x["ingredient_id"] == ing)

    def listed(self, who: Any = None, **params: Any) -> Any:
        got = self.call("GET", COUNTS, who, params={"location_id": str(self.w.loc), **params})
        assert got.status_code == 200, got.text
        return got.json()

    def shortage(self) -> int:
        """Finanzas' `inventory_shortage`, as its route answers it."""
        today = dt.datetime.now(dt.UTC).date()
        got = self.ok("GET", "/v1/finance/income-statement", params={
            "start": str(today - dt.timedelta(days=2)), "end": str(today + dt.timedelta(days=1)),
            "location_id": str(self.w.loc)})  # fmt: skip
        return int(got["total"]["lines"]["inventory_shortage"])


@pytest.fixture
def b(w: World) -> Books:
    return Books(w)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def test_the_differences_are_the_ledgers_and_the_income_statements(b: Books) -> None:
    beef, rice, lime, salt = (
        b.ingredient("Res", "0.21", "18000"),
        b.ingredient("Arroz", "0.0333", "1000"),
        b.ingredient("Limón", "0.03", "100"),
        b.ingredient("Sal", None, "100"),
    )
    id = b.count((beef, "16000"), (rice, "975"), (lime, "150"), (salt, "40"))
    got = b.variance(id)
    seen = [
        (x["name"], x["expected_qty"], x["counted_qty"], x["difference_qty"], x["difference_value"],
         x["over_tolerance"]) for x in got["lines"]
    ]  # fmt: skip
    assert seen == [
        ("Res", "18000", "16000", "-2000", -42000, True),
        ("Arroz", "1000", "975", "-25", -83, False),  # 83.25 centavos
        ("Sal", "100", "40", "-60", None, True),  # no cost: it is missing, and worth nobody knows
        ("Limón", "100", "150", "50", 150, True),
    ]
    assert (got["count_id"], got["location_id"]) == (id, str(b.w.loc))
    assert (got["difference_value"], got["over_tolerance_value"]) == (-41933, -41850)
    assert got["counted_value"] - got["expected_value"] == got["difference_value"]
    assert [g["name"] for g in got["by_area"]] == ["Sin área"]
    assert b.listed()["items"][0]["difference_value"] == -41933 == -b.shortage()


def test_a_sale_or_waste_that_arrives_late_shrinks_it_everywhere(b: Books) -> None:
    beef = b.ingredient("Res", "0.10", "1000")
    before = b.w.one("select clock_timestamp()")  # the clock that stamps the count (#1701)
    id = b.count((beef, "900"))
    assert (b.line(id, beef)["difference_qty"], b.shortage()) == ("-100", 1000)
    b.move(beef, "sale", "-60", before)
    late = b.line(id, beef)
    assert (late["expected_qty"], late["counted_qty"], late["difference_qty"]) == (
        "940", "900", "-40")  # fmt: skip
    assert late["difference_value"] == -400 == b.listed()["items"][0]["difference_value"]
    assert b.shortage() == 400
    b.ok("POST", "/v1/inventory/waste", 201, json={
        "location_id": str(b.w.loc), "subject_kind": "ingredient", "subject_id": beef, "qty": "40",
        "unit": "g", "reason_code": "expired", "occurred_at": before.isoformat()})  # fmt: skip
    late = b.line(id, beef)
    assert (late["expected_qty"], late["difference_qty"], late["difference_value"]) == (
        "900", "0", 0)  # fmt: skip
    assert late["over_tolerance"] is False and b.shortage() == 0
    assert late["waste_qty"] == "40"


def test_the_tolerance_is_the_ingredients_else_the_restaurants(b: Books) -> None:
    loose = b.ingredient(
        "Cilantro", have="1000", levels=[{"location_id": str(b.w.loc), "tolerance_pct": "10"}]
    )
    plain = b.ingredient("Arroz", have="1000")
    id = b.count((loose, "900"), (plain, "970"))

    def seen() -> list[tuple[str, bool]]:
        return [(x["tolerance_pct"], x["over_tolerance"]) for x in b.variance(id)["lines"]]

    assert seen() == [("10", False), ("3", False)]  # exactly the tolerance is inside
    b.w.admin.execute(
        "update public.tenant set settings = settings || '{\"variance_tolerance_pct\": \"2.5\"}'"
        " where id = %s", (b.w.mine.tenant,),
    )  # fmt: skip
    assert seen() == [("10", False), ("2.5", True)]


def test_nothing_expected_or_less_is_always_over(b: Books) -> None:
    found, sold = b.ingredient("Epazote"), b.ingredient("Piña")
    b.move(sold, "sale", "-50", _now())
    id = b.count((found, "5"), (sold, "0"))
    for ing, was, more in ((found, "0", "5"), (sold, "-50", "50")):
        x = b.line(id, ing)
        assert (x["expected_qty"], x["difference_qty"], x["over_tolerance"]) == (was, more, True)


def test_the_areas_add_up_to_the_total(b: Books) -> None:
    kitchen, bar = (
        b.ok("POST", "/v1/storage-areas", 201,
             json={"location_id": str(b.w.loc), "name": n, "sort_order": k})["id"]
        for k, n in enumerate(("Cocina", "Barra"))
    )  # fmt: skip

    def at(name: str, area: str) -> str:
        level = {"location_id": str(b.w.loc), "storage_area_id": area}
        return b.ingredient(name, have="1000", levels=[level])

    lines = [at("Res", kitchen), at("Pollo", kitchen), at("Ron", bar), b.ingredient("Sal")]
    got = b.variance(b.count(*zip(lines, ("800", "990", "500", "10"), strict=True)))
    assert [
        (g["storage_area_id"], g["name"], g["difference_value"], g["over_tolerance_value"])
        for g in got["by_area"]
    ] == [(kitchen, "Cocina", -2100, -2000), (bar, "Barra", -5000, -5000),
          (None, "Sin área", 100, 100)]  # fmt: skip
    for total in ("difference_value", "over_tolerance_value"):
        assert sum(g[total] for g in got["by_area"]) == got[total]


def test_waste_is_since_the_count_before_of_that_ingredient_there(b: Books) -> None:
    beef, rice = b.ingredient("Res", have="1000"), b.ingredient("Arroz", have="1000")

    def waste(qty: str) -> str:
        return str(b.ok("POST", "/v1/inventory/waste", 201, json={
            "location_id": str(b.w.loc), "subject_kind": "ingredient", "subject_id": beef,
            "qty": qty, "unit": "g", "reason_code": "expired"})["id"])  # fmt: skip

    waste("10")
    first = b.count((beef, "990"))
    waste("20")
    b.ok("DELETE", f"/v1/inventory/waste/{waste('5')}", 204)
    b.count((rice, "1000"))  # not of beef
    b.count((beef, "1"), loc=b.w.loc2)  # not here
    second = b.count((beef, "970"))
    waste("40")
    assert [b.line(x, beef)["waste_qty"] for x in (first, second)] == ["10", "20"]


def test_an_undone_count_is_gone(b: Books) -> None:
    beef = b.ingredient("Res", have="1000")
    keep, undone = b.count((beef, "900")), b.count((beef, "500"))
    b.ok("DELETE", f"{COUNTS}/{undone}", 204)
    assert [x["id"] for x in b.listed()["items"]] == [keep]
    assert error(b.call("GET", f"{COUNTS}/{undone}/variance"))[:2] == (404, "not_found")
    assert b.shortage() == 1000 == -b.variance(keep)["difference_value"]


def test_an_open_count_has_no_differences_yet(b: Books) -> None:
    beef = b.ingredient("Res", have="1000")
    id = b.count((beef, "900"))
    b.w.admin.execute(
        "update public.stock_count set status = 'open', closed_at = null where id = %s", (id,)
    )
    (row,) = b.listed()["items"]
    assert (row["status"], row["closed_at"], row["difference_value"]) == ("open", None, None)
    assert b.listed(status="open")["items"] == [row] and b.listed(status="closed")["items"] == []
    refused = b.call("GET", f"{COUNTS}/{id}/variance")
    assert error(refused)[:2] == (409, "conflict")


def test_the_list_pages_newest_first(b: Books) -> None:
    beef = b.ingredient("Res", have="1000")
    ids = [b.count((beef, q)) for q in ("990", "980", "970")]
    b.count((beef, "1"), loc=b.w.loc2)
    one = b.listed(limit=2)
    two = b.listed(limit=2, cursor=one["next_cursor"])
    assert [x["id"] for x in one["items"] + two["items"]] == ids[::-1]
    assert two["next_cursor"] is None
    assert [x["difference_value"] for x in one["items"]] == [-100, -100]
    assert one["items"][0]["progress"] == {"total": 1, "counted": 1}
    same = b.count((beef, "970"))  # nothing changed: zero, not unknown
    assert b.listed()["items"][0]["id"] == same
    assert b.listed()["items"][0]["difference_value"] == 0


def test_who_reads_what(b: Books) -> None:
    w = b.w
    beef = b.ingredient("Res", have="1000")
    here, there = b.count((beef, "900")), b.count((beef, "900"), loc=w.loc2)
    kitchen, support, cashier = (w.member(r) for r in ("kitchen", "support", "cashier"))
    assert [x["difference_value"] for x in b.listed(kitchen)["items"]] == [None]
    assert b.call("GET", f"{COUNTS}/{here}/variance", kitchen).status_code == 403
    assert b.call("GET", f"{COUNTS}/{here}/variance", support).status_code == 200
    for who in (support, cashier):  # `inventory.count` is not theirs
        got = b.call("GET", COUNTS, who, params={"location_id": str(w.loc)})
        assert got.status_code == 403
    manager = w.member("manager", locations=[w.loc])
    assert b.call("GET", f"{COUNTS}/{here}/variance", manager).status_code == 200
    assert b.call("GET", f"{COUNTS}/{there}/variance", manager).status_code == 404
    other = {"location_id": str(w.loc2)}
    assert b.call("GET", COUNTS, manager, params=other).status_code == 404
    assert b.call("GET", f"{COUNTS}/{here}/variance", w.other).status_code == 404
    assert b.call("GET", COUNTS, w.other, params=other).status_code == 404
    assert b.call("GET", f"{COUNTS}/{uuid4()}/variance").status_code == 404


def test_a_pin_session_reads_no_money(pins: Pins) -> None:
    pin = auth(pins.staff_token(pins.session()))
    url = f"{COUNTS}/{uuid4()}/variance"
    assert pins.api.get(url, headers=pin).status_code == 403
    listed = pins.api.get(COUNTS, headers=pin, params={"location_id": str(pins.rig.here)})
    assert listed.status_code == 200  # the demo's count is there, without its money
    assert [x["difference_value"] for x in listed.json()["items"]] == [None]


def _receipt(b: Books, ing: str, paid: int) -> str:
    return str(b.ok("POST", "/v1/inventory/receipts", 201, json={
        "location_id": str(b.w.loc), "ingredient_id": ing, "qty": "5", "unit": "kg",
        "paid": paid})["id"])  # fmt: skip


def test_a_wrong_price_taken_back_does_not_stay_in_the_count(b: Books) -> None:
    beef = b.ingredient("Res", "0.20", "1000")
    wrong = _receipt(b, beef, 10_000_000)  # $100,000 instead of $1,000: $20 a gram
    id = b.count((beef, "5900"))
    assert (b.line(id, beef)["difference_value"], b.shortage()) == (-200_000, 200_000)
    b.ok("POST", f"/v1/purchases/{wrong}/reverse")
    line = b.line(id, beef)  # 4,900 g more than the 1,000 there were, at $0.20
    assert Decimal(line["unit_cost"]) == Decimal("0.2")
    assert (line["difference_qty"], line["difference_value"]) == ("4900", 98_000)
    assert b.shortage() == -98_000
    assert b.listed()["items"][0]["difference_value"] == 98_000
    assert b.w.one("select on_hand from public.stock_level where ingredient_id = %s",
                   UUID(beef)) == 5900  # fmt: skip
    b.move(beef, "sale", "-100", _now() - dt.timedelta(hours=1))  # late: at the right cost too
    assert b.line(id, beef)["difference_value"] == 100_000
    b.ok("DELETE", f"{COUNTS}/{id}", 204)
    assert b.shortage() == 0


def test_only_the_counts_that_used_the_price_change(b: Books) -> None:
    beef = b.ingredient("Res", "0.20", "1000")
    before = b.count((beef, "900"))
    first = _receipt(b, beef, 150_000)  # $0.30
    between = b.count((beef, "5800"))
    second = _receipt(b, beef, 200_000)  # $0.40
    after = b.count((beef, "10700"))
    b.ok("POST", f"/v1/purchases/{second}/reverse")
    costs = [Decimal(b.line(x, beef)["unit_cost"]) for x in (before, between, after)]
    assert costs == [Decimal("0.2"), Decimal("0.3"), Decimal("0.3")]
    b.ok("POST", f"/v1/purchases/{first}/reverse")
    costs = [Decimal(b.line(x, beef)["unit_cost"]) for x in (before, between, after)]
    assert costs == [Decimal("0.2")] * 3
    total = sum(x["difference_value"] for x in b.listed()["items"])
    assert total == -b.shortage()


def test_with_no_price_left_the_difference_has_no_cost(b: Books) -> None:
    salt = b.ingredient("Sal", None, "100")
    wrong = _receipt(b, salt, 10_000_000)
    id = b.count((salt, "5000"))
    b.ok("POST", f"/v1/purchases/{wrong}/reverse")
    line = b.line(id, salt)
    assert (line["unit_cost"], line["difference_value"]) == (None, None)
    assert b.shortage() == 0


def test_waste_at_a_wrong_price_is_corrected_and_can_still_be_undone(b: Books) -> None:
    beef = b.ingredient("Res", "0.20", "1000")
    wrong = _receipt(b, beef, 10_000_000)
    kept, undone, after = (
        b.ok("POST", "/v1/inventory/waste", 201, json={
            "location_id": str(b.w.loc), "subject_kind": "ingredient", "subject_id": beef,
            "qty": qty, "unit": "g", "reason_code": "other",
            "occurred_at": _now().isoformat()})["id"]
        for qty in ("100", "50", "10")
    )  # fmt: skip
    b.ok("DELETE", f"/v1/inventory/waste/{undone}", 204)

    def wasted() -> int:
        return int(b.w.one("select -sum(value) from public.stock_movement where kind = 'waste'"
                           " and ingredient_id = %s", UUID(beef)))  # fmt: skip

    assert wasted() == 220_000
    b.ok("POST", f"/v1/purchases/{wrong}/reverse")
    assert wasted() == 2_200
    assert b.w.one("select value from public.waste_entry_cost where waste_entry_id = %s",
                   UUID(kept)) == 2_000  # fmt: skip
    b.ok("DELETE", f"/v1/inventory/waste/{after}", 204)
    assert wasted() == 2_000


def _throw(b: Books, ing: str, qty: str = "100") -> str:
    return str(b.ok("POST", "/v1/inventory/waste", 201, json={
        "location_id": str(b.w.loc), "subject_kind": "ingredient", "subject_id": ing,
        "qty": qty, "unit": "g", "reason_code": "other",
        "occurred_at": _now().isoformat()})["id"])  # fmt: skip


def _waste_cost(b: Books, entry: str) -> int:
    return int(b.w.one("select value from public.waste_entry_cost where waste_entry_id = %s",
                       UUID(entry)))  # fmt: skip


@pytest.mark.parametrize("second", [15_000_000, 10_000_000], ids=["another price", "the same"])
def test_two_wrong_purchases_cancelled_in_the_order_they_came(b: Books, second: int) -> None:
    beef = b.ingredient("Res", "0.20", "1000")
    first = _receipt(b, beef, 10_000_000)
    waste, id = _throw(b, beef), b.count((beef, "5000"))
    later = _receipt(b, beef, second)
    for x in (first, later):
        b.ok("POST", f"/v1/purchases/{x}/reverse")
    assert _waste_cost(b, waste) == 2_000
    assert Decimal(b.line(id, beef)["unit_cost"]) == Decimal("0.2")


def test_a_duplicate_cancelled_leaves_what_the_standing_one_explains(b: Books) -> None:
    beef = b.ingredient("Res", "0.20", "1000")
    twice = _receipt(b, beef, 150_000)
    _receipt(b, beef, 150_000)  # $0.30 again: this one stands
    waste, id = _throw(b, beef), b.count((beef, "5000"))
    _receipt(b, beef, 250_000)  # $0.50, after them
    b.ok("POST", f"/v1/purchases/{twice}/reverse")
    assert _waste_cost(b, waste) == 3_000
    assert Decimal(b.line(id, beef)["unit_cost"]) == Decimal("0.3")


def test_a_count_of_one_ingredient_is_what_there_is_and_a_repeat_changes_nothing(b: Books) -> None:
    """TM-2067: the panel of an ingredient. A sale lands after it was opened; then the answer of
    the count is lost and the same count is sent again, after another sale."""
    ing = b.ingredient("Tomate", have="700")

    def on_hand() -> Decimal:
        rows = b.ok("GET", "/v1/inventory/stock", params={"location_id": str(b.w.loc)})["items"]
        return Decimal(next(r["on_hand"] for r in rows if r["ingredient_id"] == ing))

    def send(qty: str, key: str) -> Any:
        return b.w.api.post(
            "/v1/inventory/quick-counts",
            headers={**b.w.as_(b.w.mine), "Idempotency-Key": key},
            json={"location_id": str(b.w.loc),
                  "lines": [{"ingredient_id": ing, "entries": [{"qty": qty, "unit": "kg"}]}]},
        )  # fmt: skip

    b.move(ing, "sale", "-200", _now())  # 500 g left; the screen still shows 700
    first = send("4", "tm-2067-one-count")
    assert first.status_code == 201, first.text
    assert on_hand() == 4000
    assert Decimal(b.line(first.json()["id"], ing)["expected_qty"]) == 500
    b.move(ing, "sale", "-100", _now())  # sold after the count: it comes off what was counted
    again = send("4", "tm-2067-one-count")
    assert (again.status_code, again.json()["id"]) == (201, first.json()["id"])
    assert on_hand() == 3900
    assert send("5", "tm-2067-one-count").status_code == 409  # another figure needs its own key
    assert on_hand() == 3900
