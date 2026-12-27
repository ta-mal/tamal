"""TM-210: `GET /v1/reports/losses` against the database, in a tenant of the tests' own. The rules
are in `packages/api-contracts/tests/test_losses.py`; here, that the facts are the right ones."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (fixtures)
from menu_rig import error
from pin_session_rig import Pins
from route_rig import auth
from test_alerts_route_db import Bell
from test_purchases_route_db import Shop

from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role

pytestmark = pytest.mark.db
URL = "/v1/reports/losses"


class Lost(Bell):
    def __init__(self, w: World) -> None:
        super().__init__(w)
        self.now = dt.datetime.now(dt.UTC)
        # two days back for the clock's zone and the 04:00 cutoff, one ahead
        self.days = {"start": str(self.today - dt.timedelta(2)), "end": str(self.today)}

    def report(self, who: Any = None, **params: Any) -> Any:
        got = self.call("GET", URL, who, params={**self.days, **params})
        assert got.status_code == 200, got.text
        body = got.json()
        parts = [body[p] for p in ("shortage", "waste", "price_rises") if body[p] is not None]
        assert all(p["value"] == sum(x["value"] for x in p["lines"]) for p in parts)
        assert body["total"] in (None, sum(p["value"] for p in parts))
        return body

    def money(self, **params: Any) -> tuple[int | None, int, int, int | None]:
        r = self.report(**params)
        short = None if r["shortage"] is None else r["shortage"]["value"]
        return short, r["waste"]["value"], r["price_rises"]["value"], r["total"]

    def waste(self, ing: str, qty: str, loc: UUID | None = None, **extra: Any) -> str:
        return str(self.ok("POST", "/v1/inventory/waste", 201, json={
            "location_id": str(loc or self.w.loc), "subject_kind": "ingredient", "subject_id": ing,
            "qty": qty, "unit": "g", "reason_code": "expired", **extra})["id"])  # fmt: skip

    def buy(self, ing: str, qty: str, paid: int, loc: UUID | None = None) -> str:
        return str(self.ok("POST", "/v1/inventory/receipts", 201, json={
            "location_id": str(loc or self.w.loc), "ingredient_id": ing, "qty": qty, "unit": "g",
            "paid": paid, "includes_iva": False})["id"])  # fmt: skip

    def stocked(self, name: str, have: str = "2000", cost: str = "0.10") -> str:
        """With a cost since three days ago."""
        made = self.ingredient(name, None)
        self.price(made, cost, 3)
        if have != "0":
            self.ok("POST", "/v1/inventory/adjustments", 201, json={
                "location_id": str(self.w.loc), "kind": "opening_balance",
                "lines": [{"ingredient_id": made, "qty": have, "unit": "g"}]})  # fmt: skip
        return made

    def closed(self, count: str, at: str) -> None:
        self.w.admin.execute(
            "update public.stock_count set started_at = %s, closed_at = %s where id = %s",
            (at, at, UUID(count)),
        )

    def statement(self, line: str, **params: Any) -> int:
        got = self.ok("GET", "/v1/finance/income-statement", params={**self.days, **params})
        return int(got["total"]["lines"][line])


@pytest.fixture
def b(w: World) -> Lost:
    return Lost(w)


def test_every_peso_once_on_the_real_ledger(b: Lost) -> None:
    """The scenario worked out by hand in `test_losses.py`, made with the app's own calls:
    missing $30.00, wasted $40.00, rise $30.00."""
    beef = b.stocked("Res")
    b.waste(beef, "100")  # at $0.10, before the rise
    b.buy(beef, "1000", 15000)  # 2,900 g
    b.waste(beef, "200")  # 2,700 g
    first = b.count((beef, "2400"))  # 300 missing
    second = b.count((beef, "2500"))  # 100 found again
    assert b.money() == (3000, 4000, 3000, 10000)
    r = b.report()
    (rise,) = r["price_rises"]["lines"]
    assert (rise["qty"], rise["counted_elsewhere_qty"]) == ("1000", "400")
    assert (float(rise["old_unit_cost"]), float(rise["new_unit_cost"])) == (0.10, 0.15)
    assert [(x["qty"], x["times"]) for x in r["shortage"]["lines"]] == [("200", 2)]
    assert [(x["qty"], x["times"]) for x in r["waste"]["lines"]] == [("300", 2)]
    # the same figures as the screens that already say them
    assert r["waste"]["value"] == b.statement("waste_value")
    assert -r["shortage"]["value"] == sum(
        b.variance(id)["over_tolerance_value"] for id in (first, second)
    )


@pytest.mark.parametrize(("paid", "value"), [(12000, 2000), (11999, 0), (9000, 0)])
def test_a_purchase_that_raised_the_cost_a_fifth(b: Lost, paid: int, value: int) -> None:
    beef = b.stocked("Res", "0")
    b.buy(beef, "1000", paid)
    assert b.report()["price_rises"]["value"] == value
    b.buy(beef, "1000", paid)  # at the new price already: it raised nothing
    assert b.report()["price_rises"]["value"] == value


def test_a_typed_cost_is_no_purchase_and_is_what_the_next_one_is_compared_with(b: Lost) -> None:
    beef = b.stocked("Res", "0")
    b.price(beef, "0.20", 1)
    b.buy(beef, "1000", 21000)
    assert b.report()["price_rises"] == {"value": 0, "lines": []}
    first = b.ingredient("Sal", None)  # its first cost is no rise
    b.buy(first, "1000", 21000)
    assert b.report()["price_rises"]["lines"] == []


def test_a_cancelled_purchase_takes_its_rise_and_corrects_the_rest(b: Lost) -> None:
    beef = b.stocked("Res")
    wrong = b.buy(beef, "100", 15000)  # $1.50 the gram for $0.15
    b.waste(beef, "100")
    id = b.count((beef, "1500"))  # of 2,000: 500 missing, so the 100 bought are all in it
    assert b.money() == (75000, 15000, 0, 90000)
    b.ok("POST", f"/v1/purchases/{wrong}/reverse")
    # TM-1470 gave the waste and the count their right cost back: 400 of 1,900 g, and 100, at $0.10
    assert b.money() == (4000, 1000, 0, 5000)
    assert b.statement("waste_value") == 1000
    assert b.variance(id)["over_tolerance_value"] == -4000
    right = b.buy(beef, "1000", 15000)
    (rise,) = b.report()["price_rises"]["lines"]
    assert (rise["purchase_id"], rise["value"]) == (right, 5000)


def test_undone_waste_and_an_undone_count_are_out(b: Lost) -> None:
    beef = b.stocked("Res")
    kept, undone = b.waste(beef, "100"), b.waste(beef, "50")
    count = b.count((beef, "1000"))
    b.ok("DELETE", f"/v1/inventory/waste/{undone}", 204)
    r = b.report()
    assert kept and [(x["qty"], x["times"]) for x in r["waste"]["lines"]] == [("100", 1)]
    assert r["waste"]["value"] == 1000 == b.statement("waste_value")
    b.ok("DELETE", f"/v1/inventory/counts/{count}", 204)
    r = b.report()
    assert (r["total"], r["shortage"], r["counted_location_ids"]) == (None, None, [])


def test_the_counts_are_what_conteos_says_also_after_a_late_sale(b: Lost) -> None:
    beef, rice = b.stocked("Res"), b.stocked("Arroz", "1000", "0.0333")
    salt = b.ingredient("Sal", None, "100")
    before = b.w.one("select clock_timestamp()")  # the clock that stamps the counts (#1701)
    ids = [b.count((beef, "1900"), (rice, "900"), (salt, "40")), b.count((beef, "1800"))]
    b.move(beef, "sale", "-60", before)
    found = [b.variance(id) for id in ids]
    assert found[0]["over_tolerance_value"] != 0
    r = b.report()
    assert -r["shortage"]["value"] == sum(v["over_tolerance_value"] for v in found)
    assert [x["name"] for x in r["shortage"]["lines"]] == ["Res", "Arroz"]  # the salt has no cost


def test_the_tolerance_is_the_ingredients(b: Lost) -> None:
    loose = b.ingredient(
        "Cilantro", have="1000", levels=[{"location_id": str(b.w.loc), "tolerance_pct": "10"}]
    )
    edge = b.ingredient("Arroz", have="1000")
    b.count((loose, "900"), (edge, "970"))  # each exactly its own
    assert b.money() == (0, 0, 0, 0)
    b.count((loose, "800"), (edge, "940"))  # 100 of 900 and 30 of 970
    assert [x["name"] for x in b.report()["shortage"]["lines"]] == ["Cilantro", "Arroz"]


def test_each_branch_on_its_own_and_then_added(b: Lost) -> None:
    beef = b.stocked("Res")
    b.count((beef, "1900"))
    two = str(b.w.loc2)
    r = b.report()
    assert (r["counted_location_ids"], r["uncounted_location_ids"]) == ([str(b.w.loc)], [two])
    assert r["total"] == 1000
    assert b.report(location_id=two)["total"] is None
    b.count((beef, "500"), loc=b.w.loc2)  # a surplus there pays for nothing here
    assert (b.money(), b.report()["uncounted_location_ids"]) == ((1000, 0, 0, 1000), [])
    b.waste(beef, "100", b.w.loc2)
    b.buy(beef, "1000", 20000, b.w.loc2)
    # its rise is not touched by what is missing in the first
    assert b.money(location_id=two) == (0, 1000, 10000, 11000)
    assert b.money(location_id=str(b.w.loc)) == (1000, 0, 0, 1000)
    assert b.money() == (1000, 1000, 10000, 12000)


def test_the_month_is_of_business_days(b: Lost) -> None:
    beef = b.stocked("Res", "10000")
    october = {"start": "2025-10-01", "end": "2025-10-31"}
    # the branch closes its day at 04:00, UTC-6
    for at, inside in (
        ("2025-10-01T03:59:59-06:00", False), ("2025-10-01T04:00:00-06:00", True),
        ("2025-11-01T03:59:59-06:00", True), ("2025-11-01T04:00:00-06:00", False),
    ):  # fmt: skip
        id = b.count((beef, "1000"))
        b.closed(id, at)
        assert (b.report(**october)["shortage"] is not None) is inside, at
        b.ok("DELETE", f"/v1/inventory/counts/{id}", 204)


def test_the_waste_of_the_first_and_the_last_day(b: Lost) -> None:
    beef = b.stocked("Res", "10000")
    for ago, qty in ((3, "1"), (2, "20"), (0, "300")):
        self_at = b.now - dt.timedelta(ago)
        b.waste(beef, qty, occurred_at=self_at.isoformat())
    days = [
        r[0] for r in b.w.admin.execute(
            "select distinct business_date from public.stock_movement where tenant_id = %s"
            " and kind = 'waste' order by 1", (b.w.mine.tenant,)).fetchall()
    ]  # fmt: skip
    for start, end, value in ((0, 2, 3210), (1, 2, 3200), (1, 1, 200), (0, 1, 210)):
        params = {"start": str(days[start]), "end": str(days[end])}
        got = b.report(**params)["waste"]["value"]
        assert got == value == b.statement("waste_value", **params)


def test_an_invoice_counts_on_its_own_day_and_loses_to_a_cost_typed_that_day(w: World) -> None:
    shop, b = Shop(w), Lost(w)
    b.price(shop.tomato, "0.01", 9)
    doc = shop.draft(ago=1)
    shop.usual(doc)
    (rise,) = b.report()["price_rises"]["lines"]
    day = b.w.one("select document_date from public.purchase_doc where id = %s", UUID(doc["id"]))
    assert (rise["purchase_id"], rise["document_date"]) == (doc["id"], str(day))
    before = {"start": "2026-01-01", "end": str(day - dt.timedelta(1))}
    assert b.report(**before)["price_rises"]["lines"] == []
    # a person said another cost that day: it is the one that counts, so the invoice raised nothing
    w.admin.execute(
        "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
        " effective_from, source, entered_by, created_at) values (%s, %s, 0.011, %s, 'manual', %s,"
        " now() - interval '1 hour')",
        (w.mine.tenant, UUID(shop.tomato), day, w.mine.user),
    )
    assert b.report()["price_rises"]["lines"] == []


def test_a_dearer_invoice_is_compared_with_the_receipt_of_that_morning(w: World) -> None:
    """A receipt has who typed it, and is a purchase all the same: 1,000 g at $0.01, then 20 kg for
    $400.00 at $0.02: $200.00 more. Another receipt at $0.02, that day or the next, rose nothing."""
    shop, b = Shop(w), Lost(w)
    w.admin.execute(
        "delete from public.ingredient_price where ingredient_id = %s", (UUID(shop.tomato),)
    )
    b.price(shop.tomato, "0.01", 9)
    b.buy(shop.tomato, "1000", 1000)
    doc = shop.draft(ago=0)
    assert shop.usual(doc).status_code == 200
    (rise,) = b.report()["price_rises"]["lines"]
    assert (rise["purchase_id"], rise["old_unit_cost"], rise["value"]) == (doc["id"], "0.01", 20000)
    b.buy(shop.tomato, "20000", 40000)
    assert [x["purchase_id"] for x in b.report()["price_rises"]["lines"]] == [doc["id"]]
    for sql in (
        "update public.ingredient_price set effective_from = effective_from - 1"
        " where ingredient_id = %s",
        "update public.purchase_doc set document_date = document_date - 1 where tenant_id ="
        " (select tenant_id from public.ingredient where id = %s)",
    ):
        w.admin.execute(sql, (UUID(shop.tomato),))
    b.buy(shop.tomato, "20000", 40000)
    assert [x["purchase_id"] for x in b.report()["price_rises"]["lines"]] == [doc["id"]]


def test_two_rises_and_the_cost_of_what_was_lost(b: Lost) -> None:
    """1,000 g at $0.15 and 1,000 g at $0.20 where it cost $0.10, then 1,000 g missing at $0.20:
    they are the second purchase's, and the first rise keeps its $50.00."""
    beef = b.stocked("Res", "0")
    first = b.buy(beef, "1000", 15000)
    b.buy(beef, "1000", 20000)
    b.count((beef, "1000"))
    assert b.money() == (20000, 0, 5000, 25000)
    (rise,) = b.report()["price_rises"]["lines"]
    assert (rise["purchase_id"], rise["counted_elsewhere_qty"]) == (first, "0")
    # the cost was typed back to what it was: 500 g wasted at $0.10 carry no rise
    lime = b.stocked("Limón", "0")
    b.buy(lime, "1000", 15000)
    b.ok("PATCH", f"/v1/ingredients/{lime}", json={"unit_cost": "0.10"})
    b.waste(lime, "500")
    assert b.money() == (20000, 5000, 10000, 35000)


def test_the_range_is_checked(b: Lost) -> None:
    for params, status in (
        ({"start": "2026-12-02", "end": "2026-12-01"}, 422),
        ({"start": "2025-01-01", "end": "2026-01-02"}, 422),
        ({"start": "2025-01-01", "end": "2026-01-01"}, 200),
        ({"location_id": str(uuid4())}, 404),
    ):
        assert b.call("GET", URL, params={**b.days, **params}).status_code == status, params


def test_who_reads_it(b: Lost) -> None:
    b.count((b.stocked("Res"), "1000"))
    w = b.w
    # another tenant's: nothing of mine, nor my branch
    theirs = b.report(w.other)
    assert (theirs["total"], theirs["counted_location_ids"]) == (None, [])
    assert b.call("GET", URL, w.other, params={**b.days, "location_id": str(w.loc)}
                  ).status_code == 404  # fmt: skip
    # an admin of one branch sees that one alone
    one = w.member("admin", locations=[w.loc2])
    got = b.report(one)
    assert (got["total"], got["uncounted_location_ids"]) == (None, [str(w.loc2)])
    assert b.call("GET", URL, one, params={**b.days, "location_id": str(w.loc)}).status_code == 404
    for role in ("manager", "cashier", "waiter", "kitchen"):
        r = b.call("GET", URL, w.member(role), params=b.days)
        assert error(r)[:2] == (403, "forbidden"), role


def test_whoever_reads_resumen_reads_what_its_lines_are_made_of() -> None:
    """Row-level security would leave out, without a word, what one of these is missing."""
    needs = {Permission.costing_read, Permission.purchasing_read, Permission.inventory_read}
    held = [ROLE_PERMISSIONS[r] for r in Role if Permission.finance_read in ROLE_PERMISSIONS[r]]
    assert held and all(needs <= set(h) for h in held)


def test_a_pin_session_reads_none(pins: Pins) -> None:
    answer = pins.api.get(URL, params={"start": "2026-12-01", "end": "2026-12-07"},
                          headers=auth(pins.staff_token(pins.session())))  # fmt: skip
    assert error(answer)[:2] == (403, "forbidden")
