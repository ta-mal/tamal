"""TM-212: the alerts on the real API, in a tenant of the tests' own.

A cost that rose 20 % or more, a stock under its minimum, a last count with shortages over tolerance
and a dish over its target are one alert each, updated while they last. A seen one comes back only if
the problem gets worse; one that ended is forgotten.
"""

# ruff: noqa: E501

import datetime as dt
import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as NotYet
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (fixtures)
from pin_session_rig import Pins
from route_rig import auth
from test_count_variance_route_db import Books

from mermia_api.v1 import alerts as route

pytestmark = pytest.mark.db
ALERTS = "/v1/alerts"


class Bell(Books):
    def __init__(self, w: World) -> None:
        super().__init__(w)
        self.today: dt.date = w.one("select app.price_today(%s)", w.mine.tenant)

    def alerts(self, who: Any = None, **params: Any) -> list[dict[str, Any]]:
        got = self.call("GET", ALERTS, who, params=params)
        assert got.status_code == 200, got.text
        items: list[dict[str, Any]] = got.json()["items"]
        return items

    def one(self, kind: str | None = None) -> dict[str, Any]:
        (alert,) = self.alerts(**({"kind": kind} if kind else {}))
        return alert

    def states(self) -> list[tuple[str, str]]:
        return [(a["kind"], a["status"]) for a in self.alerts()]

    def see(self, alert: dict[str, Any], **kw: Any) -> Any:
        """As the screen does: with the `level` it shows."""
        body = {"level": alert["level"]}
        return self.ok("POST", f"{ALERTS}/{alert['id']}/ack", json=body, **kw)

    @contextmanager
    def refreshing(self) -> Iterator[psycopg.Connection[Any]]:
        """Another read that is still making the rows match."""
        with psycopg.connect(os.environ["MERMIA_DB_URL"]) as c:
            c.execute(
                "select pg_advisory_xact_lock(hashtextextended('alerts:' || %s::text, 0))",
                (self.w.mine.tenant,),
            )
            yield c

    def price(self, ing: str, cost: str, ago: int = 0) -> None:
        self.w.admin.execute(
            "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
            " effective_from, source) values (%s, %s, %s, %s, 'manual')",
            (self.w.mine.tenant, UUID(ing), cost, self.today - dt.timedelta(ago)),
        )

    def least(self, ing: str, qty: str | None, loc: UUID | None = None, **more: Any) -> None:
        self.w.admin.execute(
            "insert into public.ingredient_location (tenant_id, location_id, ingredient_id, min_qty,"
            " max_qty) values (%s, %s, %s, %s, %s) on conflict (tenant_id, ingredient_id, location_id)"
            " do update set min_qty = excluded.min_qty",
            (self.w.mine.tenant, loc or self.w.loc, UUID(ing), qty, more.get("most")),
        )

    def use(self, ing: str, qty: str) -> None:
        self.move(ing, "sale" if qty[0] == "-" else "sale_return", qty, dt.datetime.now(dt.UTC))

    def dish(self, name: str, price: int = 11600) -> str:
        made: UUID = self.w.one(
            "insert into public.menu_item (tenant_id, name) values (%s, %s) returning id",
            self.w.mine.tenant, name,
        )  # fmt: skip
        for loc in (self.w.loc, self.w.loc2):
            self.w.admin.execute(
                "insert into public.menu_item_price (tenant_id, location_id, menu_item_id,"
                " price_gross, tax_rate, effective_from) values (%s, %s, %s, %s, 0.16, '2026-01-01')",
                (self.w.mine.tenant, loc, made, price),
            )
        return str(made)

    def recipe(self, kind: str, target: str, *lines: tuple[str, str]) -> None:
        self.ok("POST", "/v1/recipes", 201, json={
            "target_kind": kind, "target_id": target, "yield_qty": "1000" if kind == "ingredient"
            else "1", "lines": [{"ingredient_id": i, "qty": q, "unit": "g"} for i, q in lines]})  # fmt: skip


@pytest.fixture
def b(w: World) -> Bell:
    return Bell(w)


# Prices -------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("before", "now", "pct"),
    [("0.10", "0.12", "20"), ("0.666667", "0.8", "20"), ("0.10", "0.1199", None),
     ("0.10", "0.05", None), ("0.10", "0.15", "50")],
)  # fmt: skip
def test_a_cost_that_rose_a_fifth_or_more(b: Bell, before: str, now: str, pct: str | None) -> None:
    beef = b.ingredient("Res", before)
    b.w.admin.execute(
        "update public.ingredient_price set effective_from = effective_from - 9"
        " where ingredient_id = %s", (UUID(beef),),
    )  # fmt: skip
    assert b.alerts() == []
    b.ok("PATCH", f"/v1/ingredients/{beef}", json={"unit_cost": now})
    got = b.alerts()
    assert [a["data"]["change_pct"] for a in got] == ([pct] if pct else [])
    if got:
        assert (got[0]["kind"], got[0]["status"], got[0]["location_id"]) == (
            "price_increase", "open", None)  # fmt: skip
        assert (got[0]["subject_kind"], got[0]["subject_id"]) == ("ingredient", beef)


def test_the_dishes_that_use_it_also_through_a_preparation(b: Bell) -> None:
    beef, salt = b.ingredient("Res", None), b.ingredient("Sal", "0.01")
    b.price(beef, "0.10", 9)
    b.price(beef, "0.12")
    stew = b.ingredient("Guiso", None)
    b.recipe("ingredient", stew, (beef, "10"))
    taco, burro, agua, gone, was = (b.dish(n) for n in ("Taco", "Burro", "Agua", "Viejo", "Antes"))
    b.recipe("menu_item", taco, (beef, "10"))
    b.recipe("menu_item", burro, (stew, "10"))
    b.recipe("menu_item", agua, (salt, "10"))
    b.recipe("menu_item", gone, (beef, "10"))
    b.recipe("menu_item", was, (beef, "10"))
    b.recipe("menu_item", was, (salt, "10"))  # its recipe changed: it does not use it any more
    b.w.admin.execute("update public.menu_item set is_active = false where id = %s", (UUID(gone),))
    data = b.one("price_increase")["data"]
    assert data["dishes"] == [
        {"menu_item_id": burro, "name": "Burro"}, {"menu_item_id": taco, "name": "Taco"}]  # fmt: skip
    assert data["affected_menu_item_ids"] == [burro, taco]
    assert (data["old_unit_price"], data["new_unit_price"]) == ("0.1", "0.12")


def test_a_seen_price_comes_back_only_if_it_rises_more(b: Bell) -> None:
    beef = b.ingredient("Res", None)
    b.price(beef, "0.10", 9)
    b.price(beef, "0.13", 6)
    first = b.one()
    assert b.see(first)["status"] == "acknowledged"
    b.price(beef, "0.125", 5)  # better, still a rise: seen, and it says today's
    now = b.one()
    assert (now["id"], now["status"], now["data"]["new_unit_price"]) == (
        first["id"], "acknowledged", "0.125")  # fmt: skip
    b.price(beef, "0.13", 4)  # back to what was seen: not worse
    assert b.one()["status"] == "acknowledged"
    b.price(beef, "0.131", 3)
    worse = b.one()
    assert (worse["id"], worse["status"], worse["acknowledged_at"]) == (first["id"], "open", None)
    assert (worse["data"]["old_unit_price"], worse["data"]["change_pct"]) == ("0.1", "31")


def test_a_price_that_went_down_is_forgotten_and_a_new_rise_is_new(b: Bell) -> None:
    beef = b.ingredient("Res", None)
    b.price(beef, "0.10", 9)
    b.price(beef, "0.13", 6)
    first = b.one()
    b.see(first)
    b.price(beef, "0.11", 5)
    assert b.alerts() == []
    assert [a["id"] for a in b.alerts(status="resolved")] == [first["id"]]
    b.price(beef, "0.14", 4)
    again = b.one()
    assert again["id"] != first["id"] and again["status"] == "open"
    b.see(again)
    # down and up again before anybody looked: still another one
    b.price(beef, "0.10", 3)
    b.price(beef, "0.135", 2)
    assert b.one()["status"] == "open" and b.one()["id"] != again["id"]


def test_a_seen_price_stays_seen_when_only_the_day_it_rose_moves(b: Bell) -> None:
    beef = b.ingredient("Res", None)
    b.price(beef, "0.10", 9)
    b.price(beef, "0.13", 6)
    b.price(beef, "0.135", 2)
    first = b.one()
    b.see(first)

    def same(since: int) -> None:
        now = b.one()
        assert (now["id"], now["status"]) == (first["id"], "acknowledged")
        assert now["data"]["since"] == str(b.today - dt.timedelta(since))
        assert now["data"]["new_unit_price"] == "0.135"

    b.w.admin.execute(
        "delete from public.ingredient_price where ingredient_id = %s and unit_price_net = 0.13",
        (UUID(beef),),
    )  # the first of the two purchases was cancelled
    same(2)
    b.price(beef, "0.13", 5)  # an invoice of days ago, entered today
    same(5)
    b.price(beef, "0.135", 7)
    same(7)
    b.price(beef, "0.11", 4)  # it was lower for a day, before the price that was seen
    same(2)
    b.price(beef, "0.14")
    assert b.one()["status"] == "open"


def test_a_cancelled_purchase_and_an_archived_ingredient_take_it_away(b: Bell) -> None:
    beef, lime = b.ingredient("Res", None), b.ingredient("Limón", None)
    b.price(beef, "0.10", 9)
    b.price(lime, "0.10", 9)
    bought = b.ok("POST", "/v1/inventory/receipts", 201, json={
        "location_id": str(b.w.loc), "ingredient_id": beef, "qty": "1", "unit": "kg",
        "paid": 15000, "includes_iva": False})  # fmt: skip
    b.price(lime, "0.15")
    assert len(b.alerts()) == 2
    b.ok("POST", f"/v1/purchases/{bought['id']}/reverse")
    assert b.one()["subject_id"] == lime
    b.ok("DELETE", f"/v1/ingredients/{lime}", 204)
    assert b.alerts() == []


# Stock --------------------------------------------------------------------------------------------


def test_low_stock_is_under_the_minimum_of_that_branch(b: Bell) -> None:
    rice = b.ingredient("Arroz", have="1000")
    b.least(rice, "1000", most="3000")
    assert b.alerts() == []  # exactly the minimum
    b.use(rice, "-1")
    low = b.one()
    assert (low["kind"], low["location_id"], low["subject_id"]) == (
        "low_stock", str(b.w.loc), rice)  # fmt: skip
    assert low["data"] == {"name": "Arroz", "base_unit": "g", "on_hand": "999", "min_qty": "1000",
                           "suggested_qty": "2001"}  # fmt: skip
    b.least(rice, "10", b.w.loc2)  # the other branch has none: its own alert
    assert {a["location_id"] for a in b.alerts()} == {str(b.w.loc), str(b.w.loc2)}
    assert [a["location_id"] for a in b.alerts(location_id=str(b.w.loc2))] == [str(b.w.loc2)]
    b.least(rice, None, b.w.loc2)
    assert len(b.alerts()) == 1


def test_a_seen_low_stock_comes_back_when_it_runs_out(b: Bell) -> None:
    rice = b.ingredient("Arroz", have="1000")
    b.least(rice, "1000")
    b.use(rice, "-500")
    first = b.one()
    b.see(first)
    b.use(rice, "-499")
    assert (b.one()["status"], b.one()["data"]["on_hand"]) == ("acknowledged", "1")
    b.use(rice, "-1")
    out = b.one()
    assert (out["id"], out["status"], out["data"]["on_hand"]) == (first["id"], "open", "0")
    b.see(out)
    b.use(rice, "-50")
    assert b.one()["status"] == "acknowledged"  # it had already run out
    b.use(rice, "100")  # some arrived, and it ran out again: not worse than when it was seen
    assert b.one()["status"] == "acknowledged"
    b.use(rice, "-100")
    assert b.one()["status"] == "acknowledged"


def test_a_stock_that_recovered_is_forgotten_even_if_nobody_looked(b: Bell) -> None:
    rice = b.ingredient("Arroz", have="1000")
    b.least(rice, "1000")
    b.use(rice, "-500")
    first = b.one()
    b.see(first)
    b.use(rice, "500")
    assert b.alerts() == []
    b.use(rice, "-500")
    second = b.one()
    assert (second["status"], second["id"] != first["id"]) == ("open", True)
    b.see(second)
    b.use(rice, "700")  # enough, and low again, with no read in between
    b.use(rice, "-700")
    third = b.one()
    assert (third["status"], third["id"] != second["id"]) == ("open", True)


def test_a_lower_minimum_does_not_make_a_seen_one_new(b: Bell) -> None:
    rice = b.ingredient("Arroz", have="500")
    b.least(rice, "1000")
    first = b.one()
    b.see(first)
    b.use(rice, "300")  # some arrived, never enough, and nobody looked
    b.use(rice, "-200")
    b.least(rice, "700")
    assert (b.one()["id"], b.one()["status"]) == (first["id"], "acknowledged")
    b.use(rice, "150")  # with the new minimum this is enough
    b.use(rice, "-150")
    assert (b.one()["status"], b.one()["id"] != first["id"]) == ("open", True)


# Counts -------------------------------------------------------------------------------------------


def test_a_count_with_shortages_names_the_biggest(b: Bell) -> None:
    beef, rice, lime, salt = (
        b.ingredient("Res", "0.21", "18000"),
        b.ingredient("Arroz", "0.0333", "1000"),
        b.ingredient("Limón", "0.03", "100"),
        b.ingredient("Sal", "0.01", "100"),
    )
    id = b.count((beef, "16000"), (rice, "975"), (lime, "150"), (salt, "40"))
    got = b.one("inventory_variance")
    assert (got["subject_kind"], got["subject_id"]) == ("count", id)
    data, shown = got["data"], b.variance(id)
    # rice is inside its tolerance; the lime that was left over does not pay for what is missing
    assert data["missing_value"] == 42000 + 60
    assert [(x["name"], x["value"]) for x in data["missing"]] == [("Res", 42000), ("Sal", 60)]
    assert data["difference_value"] == shown["difference_value"]
    assert data["over_tolerance_value"] == shown["over_tolerance_value"]


def test_a_count_inside_its_tolerance_has_none(b: Bell) -> None:
    beef = b.ingredient("Res", "0.10", "1000")
    b.count((beef, "970"))  # exactly 3 %
    assert b.alerts() == []
    b.count((beef, "900"))
    assert b.one()["data"]["missing_value"] == 700


def test_a_new_count_replaces_the_one_before_and_a_late_sale_changes_it(b: Bell) -> None:
    beef = b.ingredient("Res", "0.10", "1000")
    b.count((beef, "900"))
    first = b.one()
    b.see(first)
    before = b.w.one("select clock_timestamp()")  # the clock that stamps the count (#1701)
    second = b.count((beef, "800"))
    now = b.one()
    assert (now["subject_id"], now["status"], now["id"] != first["id"]) == (second, "open", True)
    b.see(now)
    b.move(beef, "sale", "-60", before)
    late = b.one()
    assert (late["id"], late["status"], late["data"]["missing_value"]) == (
        now["id"], "acknowledged", 400)  # fmt: skip
    b.move(beef, "sale", "-40", before)  # all of it was sold
    assert b.alerts() == []


def test_counting_one_ingredient_does_not_end_the_alert_of_another(b: Bell) -> None:
    beef, rice, salt = (b.ingredient(n, "0.10", "1000") for n in ("Res", "Arroz", "Sal"))
    first = b.count((beef, "900"), (rice, "950"))
    b.see(b.one())
    b.count((salt, "1000"))
    assert (b.one()["subject_id"], b.one()["status"]) == (first, "acknowledged")

    third = b.count((salt, "800"), (rice, "950"))  # the rice is right now: only the beef is left
    old, new = sorted(b.alerts(), key=lambda a: a["status"])
    assert (old["subject_id"], old["status"], old["data"]["missing_value"]) == (
        first, "acknowledged", 1000)  # fmt: skip
    assert [x["name"] for x in old["data"]["missing"]] == ["Res"]
    assert (new["subject_id"], new["status"], new["data"]["missing_value"]) == (third, "open", 2000)

    b.count((beef, "900"))
    assert b.one()["subject_id"] == third
    b.ok("PATCH", f"/v1/ingredients/{salt}", json={"is_active": False})
    assert b.alerts() == []


def test_an_undone_count_takes_its_alert_and_a_clean_one_ends_it(b: Bell) -> None:
    beef = b.ingredient("Res", "0.10", "1000")
    first = b.count((beef, "900"))
    b.one()
    second = b.count((beef, "800"))
    assert b.one()["subject_id"] == second
    b.ok("DELETE", f"/v1/inventory/counts/{second}", 204)
    again = b.one()
    assert (again["subject_id"], again["status"]) == (first, "open")
    b.ok("DELETE", f"/v1/inventory/counts/{first}", 204)
    assert b.alerts() == []
    b.count((beef, "900"))
    b.one()
    b.count((beef, "900"))
    assert b.alerts() == []


# Margins ------------------------------------------------------------------------------------------


def test_a_dish_under_its_goal_and_what_costing_says(b: Bell) -> None:
    beef, taco = b.ingredient("Res", "0.10"), b.dish("Taco")
    b.w.admin.execute(
        "update public.menu_item set target_food_cost_pct = 30 where id = %s", (UUID(taco),)
    )
    b.recipe("menu_item", taco, (beef, "300"))  # $30 of $100: exactly the goal
    assert b.alerts() == []
    b.recipe("menu_item", taco, (beef, "310"))
    got = b.alerts()
    assert [(a["kind"], a["status"]) for a in got] == [("margin_breach", "open")] * 2  # one each
    assert {a["location_id"] for a in got} == {str(b.w.loc), str(b.w.loc2)}
    (cost,) = b.ok("GET", "/v1/costing/dishes", params={"location_id": str(b.w.loc)})["items"]
    here = next(a for a in got if a["location_id"] == str(b.w.loc))
    assert here["subject_id"] == taco
    assert here["data"] == {
        "name": "Taco", "food_cost_pct": "31", "target_food_cost_pct": "30",
        "suggested_price": cost["suggested_price"]}  # fmt: skip
    assert cost["over_target"] and cost["suggested_price"] is not None

    b.see(here)

    def status() -> str:
        return str(next(a for a in b.alerts() if a["id"] == here["id"])["status"])

    b.recipe("menu_item", taco, (beef, "305"))
    assert status() == "acknowledged"
    b.recipe("menu_item", taco, (beef, "310"))
    assert status() == "acknowledged"
    b.recipe("menu_item", taco, (beef, "320"))
    assert status() == "open"
    b.recipe("menu_item", taco, (beef, "300"))
    assert b.alerts() == []
    b.recipe("menu_item", taco, (beef, "310"))
    assert here["id"] not in {a["id"] for a in b.alerts()} and len(b.alerts()) == 2
    b.w.admin.execute("update public.menu_item set is_active = false where id = %s", (UUID(taco),))
    assert b.alerts() == []


# Seen, who and how many ----------------------------------------------------------------------------


def test_seen_and_not_seen(b: Bell) -> None:
    rice = b.ingredient("Arroz")
    b.least(rice, "10")
    low = b.one()
    note = b.ok("POST", f"{ALERTS}/{low['id']}/ack", json={"note": "Ya lo pedí"})
    assert (note["status"], note["acknowledged_by"]) == ("acknowledged", str(b.w.mine.user))
    again = b.see(low)
    assert again["acknowledged_at"] == note["acknowledged_at"]
    assert [a["id"] for a in b.alerts(status="acknowledged")] == [low["id"]]
    assert b.alerts(status="open") == []
    back = b.ok("DELETE", f"{ALERTS}/{low['id']}/ack")
    assert (back["status"], back["acknowledged_by"], back["acknowledged_at"]) == (
        "open", None, None)  # fmt: skip
    b.ok("DELETE", f"{ALERTS}/{low['id']}/ack")
    assert b.w.audits(UUID(low["id"])) == ["alert.seen", "alert.unseen"]
    assert b.w.one(
        "select after ->> 'note' from public.audit_log where entity_id = %s and action = %s",
        UUID(low["id"]), "alert.seen",
    ) == "Ya lo pedí"  # fmt: skip
    b.least(rice, None)
    assert b.alerts() == []
    ended = b.see(low)  # tapped on a list from before it ended
    assert ended["status"] == "resolved"


def test_marking_what_the_screen_no_longer_says(b: Bell) -> None:
    beef = b.ingredient("Res", None)
    b.price(beef, "0.10", 9)
    b.price(beef, "0.13", 6)
    shown = b.one()
    assert shown["level"] == "130"
    b.price(beef, "0.30", 5)
    b.alerts()  # somebody else's read: the row already says 0.30
    worse = b.see(shown)
    assert (worse["status"], worse["level"], worse["data"]["new_unit_price"]) == (
        "open", "300", "0.3")  # fmt: skip
    assert b.w.audits(UUID(shown["id"])) == []
    assert b.see(worse)["status"] == "acknowledged"
    b.ok("DELETE", f"{ALERTS}/{shown['id']}/ack")
    b.price(beef, "0.20", 4)  # better than what is on screen: seen
    b.alerts()
    assert b.see(worse)["status"] == "acknowledged"
    b.ok("DELETE", f"{ALERTS}/{shown['id']}/ack")
    old_app = b.ok("POST", f"{ALERTS}/{shown['id']}/ack", json={})
    assert old_app["status"] == "acknowledged"


def test_support_reads_them_and_marks_none(b: Bell) -> None:
    b.least(b.ingredient("Arroz"), "10")
    support, url = b.w.member("support"), f"{ALERTS}/{b.one()['id']}/ack"
    assert len(b.alerts(support)) == 1
    assert b.call("POST", url, support, json={}).status_code == 403
    b.see(b.one())
    assert b.call("DELETE", url, support).status_code == 403
    assert b.one()["status"] == "acknowledged"


def test_who_sees_and_changes_them(b: Bell) -> None:
    rice = b.ingredient("Arroz")
    b.least(rice, "10")
    b.least(rice, "10", b.w.loc2)
    beef = b.ingredient("Res", None)
    b.price(beef, "0.10", 9)
    b.price(beef, "0.12")
    mine = {a["location_id"]: a for a in b.alerts()}
    assert set(mine) == {None, str(b.w.loc), str(b.w.loc2)}
    here = b.w.member("manager", locations=[b.w.loc])
    assert {a["location_id"] for a in b.alerts(here)} == {None, str(b.w.loc)}
    there = mine[str(b.w.loc2)]["id"]
    assert b.call("POST", f"{ALERTS}/{there}/ack", here, json={}).status_code == 404
    assert b.call("GET", ALERTS, here, params={"location_id": str(b.w.loc2)}).status_code == 404
    assert b.alerts(b.w.other) == []
    for method in ("POST", "DELETE"):
        body: dict[str, Any] = {"json": {}} if method == "POST" else {}
        url = f"{ALERTS}/{mine[str(b.w.loc)]['id']}/ack"
        assert b.call(method, url, b.w.other, **body).status_code == 404
        assert b.call(method, f"{ALERTS}/{uuid4()}/ack", **body).status_code == 404
        assert b.call(method, url, b.w.member("waiter"), **body).status_code == 403
        assert b.call(method, url, here, **body).status_code == 200
    assert b.call("GET", ALERTS, b.w.member("waiter")).status_code == 403
    # a price is the whole restaurant's: who has one branch marks it for everybody
    assert b.call("POST", f"{ALERTS}/{mine[None]['id']}/ack", here, json={}).status_code == 200
    assert [a["status"] for a in b.alerts(kind="price_increase")] == ["acknowledged"]


def test_a_pin_session_reads_low_stock_alone_and_changes_nothing(pins: Pins) -> None:
    pin = auth(pins.staff_token(pins.session()))
    got = pins.api.get(ALERTS, headers=pin, params={"limit": 200})
    assert got.status_code == 200, got.text
    assert {a["kind"] for a in got.json()["items"]} <= {"low_stock"}
    for kind in ("price_increase", "inventory_variance", "margin_breach"):
        listed = pins.api.get(ALERTS, headers=pin, params={"kind": kind})
        assert listed.json()["items"] == []
    assert pins.api.post(f"{ALERTS}/{uuid4()}/ack", headers=pin, json={}).status_code == 403


def test_the_dashboard_counts_the_open_ones(b: Bell) -> None:
    rice, lime = b.ingredient("Arroz"), b.ingredient("Limón")
    b.least(rice, "10")
    b.least(lime, "10", b.w.loc2)

    def count(**params: str) -> int:
        day = str(b.today)
        got = b.ok("GET", "/v1/reports/dashboard", params={"start": day, "end": day, **params})
        return int(got["open_alerts"])

    assert (count(), count(location_id=str(b.w.loc))) == (2, 1)
    b.see(b.alerts(location_id=str(b.w.loc))[0])
    assert (count(), count(location_id=str(b.w.loc))) == (1, 0)


def test_the_rows_of_the_earlier_plan_are_not_shown_nor_in_the_way(b: Bell) -> None:
    beef = b.ingredient("Res", None)
    b.price(beef, "0.10", 9)
    b.price(beef, "0.12")
    for day in (0, 1):
        b.w.admin.execute(
            "insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold,"
            " old_unit_price, new_unit_price, avg_unit_price)"
            " values (%s, 'price_increase', %s, %s, 16, 15, 0.1, 0.116, 0.1)",
            (b.w.mine.tenant, UUID(beef), b.today - dt.timedelta(day)),
        )
    assert b.one()["data"]["change_pct"] == "20"
    old = b.w.one("select id from public.alert where tenant_id = %s and data is null limit 1",
                  b.w.mine.tenant)  # fmt: skip
    assert b.call("POST", f"{ALERTS}/{old}/ack", json={}).status_code == 404
    assert len(b.alerts()) == 1


def test_reads_at_the_same_time_make_one_row_each(b: Bell) -> None:
    for n in range(12):
        b.least(b.ingredient(f"Insumo {n}"), "10")
    with ThreadPoolExecutor(8) as pool:
        for _ in range(3):  # each round is the restaurant's first read
            got = list(pool.map(lambda _: {a["id"] for a in b.alerts()}, range(8)))
            assert all(len(g) == 12 and g == got[0] for g in got)
            b.w.admin.execute("delete from public.alert where tenant_id = %s", (b.w.mine.tenant,))
            b.w.admin.execute(
                "update public.tenant set alerts_read_at = null where id = %s", (b.w.mine.tenant,)
            )


def test_a_read_does_not_wait_for_another_but_the_first_ever_does(b: Bell) -> None:
    b.least(b.ingredient("Arroz"), "10")
    with ThreadPoolExecutor(1) as pool:
        with b.refreshing():
            first = pool.submit(b.alerts)
            with pytest.raises(NotYet):  # nothing to show yet: never "all is well"
                first.result(0.5)
        assert len(first.result(10)) == 1
        b.least(b.ingredient("Sal"), "10")
        with b.refreshing():
            assert len(pool.submit(b.alerts).result(5)) == 1  # the rows as they are
    assert len(b.alerts()) == 2


def test_nothing_wrong_is_no_reason_to_wait(b: Bell) -> None:
    assert b.alerts() == []
    with ThreadPoolExecutor(1) as pool, b.refreshing():
        assert pool.submit(b.alerts).result(5) == []


def test_a_slow_refresh_is_a_503_and_never_costs_the_dashboard(
    b: Bell, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(route, "STATEMENT_TIMEOUT", "300ms")
    b.least(b.ingredient("Arroz"), "10")
    day = {"start": str(b.today), "end": str(b.today)}
    with b.refreshing():
        slow = b.call("GET", ALERTS)
        assert (slow.status_code, slow.headers.get("retry-after")) == (503, "5")
        told = b.ok("GET", "/v1/reports/dashboard", params=day)
        assert (told["open_alerts"], told["net_profit"]["value"]) == (0, 0)
    assert b.ok("GET", "/v1/reports/dashboard", params=day)["open_alerts"] == 1


def test_an_unchanged_problem_writes_nothing(b: Bell) -> None:
    b.least(b.ingredient("Arroz"), "10")
    id = UUID(b.one()["id"])
    before = b.w.one("select version from public.alert where id = %s", id)
    b.alerts()
    assert b.w.one("select version from public.alert where id = %s", id) == before
