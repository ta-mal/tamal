"""TM-184: goods in, waste and counts in one step on the real API, against the database, in a tenant
of the tests' own.

10 kg of tomato for $232 with IVA are $200 without: 0.02 pesos per gram and 10,000 g more. Undoing a
receipt takes the stock out and leaves the cost there would be without it, whichever of the day's
two receipts goes. A dish holds 2 pza of a taco whose salsa (1000 ml from 500 g of tomato at 80 %)
holds an adobo (100 g from 50 g of chile): throwing it away takes tomato and chile, never the salsa.
"""

from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from expenses_rig import World, world_fixture  # noqa: F401  (the fixture `w`)
from menu_rig import error

pytestmark = pytest.mark.db
RECEIPTS, WASTE, QUICK = (
    "/v1/inventory/receipts",
    "/v1/inventory/waste",
    "/v1/inventory/quick-counts",
)


class Store:
    def __init__(self, w: World) -> None:
        self.w = w
        self.tomato = self.ingredient("Jitomate")

    def call(self, method: str, url: str, who: Any = None, **kw: Any) -> Any:
        headers = {**self.w.as_(who or self.w.mine), **kw.pop("headers", {})}
        return self.w.api.request(method, url, headers=headers, **kw)

    def ok(self, method: str, url: str, status: int = 201, **kw: Any) -> Any:
        answer = self.call(method, url, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def ingredient(self, name: str, unit: str = "g", **extra: Any) -> str:
        made = self.ok("POST", "/v1/ingredients", json={"name": name, "base_unit": unit, **extra})
        return str(made["id"])

    def recipe(self, kind: str, target: Any, yields: str, *lines: tuple[str, str, str]) -> None:
        self.ok("POST", "/v1/recipes", json={
            "target_kind": kind, "target_id": str(target), "yield_qty": yields,
            "lines": [{"ingredient_id": i, "qty": q, "unit": u} for i, q, u in lines]})  # fmt: skip

    def dish(self) -> UUID:
        got: UUID = self.w.one(
            "insert into public.menu_item (tenant_id, name) values (%s, 'Taco') returning id",
            self.w.mine.tenant,
        )
        return got

    def receive(self, paid: int, qty: str = "10", unit: str = "kg", iva: bool = False,
                who: Any = None, key: str | None = None, **more: Any) -> Any:  # fmt: skip
        body = {"location_id": str(self.w.loc), "ingredient_id": self.tomato, "qty": qty,
                "unit": unit, "paid": paid, "includes_iva": iva, **more}  # fmt: skip
        return self.call(
            "POST", RECEIPTS, who, json=body, headers={"Idempotency-Key": key} if key else {}
        )

    def waste(self, subject: Any, qty: str, unit: str, kind: str = "ingredient", who: Any = None,
              **more: Any) -> Any:  # fmt: skip
        body = {"location_id": str(self.w.loc), "subject_kind": kind, "subject_id": str(subject),
                "qty": qty, "unit": unit, "reason_code": "expired", **more}  # fmt: skip
        return self.call("POST", WASTE, who, json=body)

    def count(self, *lines: tuple[str, list[tuple[str, str]]], who: Any = None, **more: Any) -> Any:
        body = {"location_id": str(self.w.loc), "lines": [
            {"ingredient_id": i, "entries": [{"qty": q, "unit": u} for q, u in e]}
            for i, e in lines], **more}  # fmt: skip
        return self.call("POST", QUICK, who, json=body)

    def cost(self, ing: str | None = None) -> str | None:
        got = self.ok("GET", f"/v1/ingredients/{ing or self.tomato}", 200)["current_cost"]
        return None if got is None else str(got)

    def on_hand(self, ing: str | None = None) -> Decimal:
        got = self.w.one(
            "select on_hand from public.stock_level where ingredient_id = %s and location_id = %s",
            UUID(ing or self.tomato), self.w.loc,
        )  # fmt: skip
        return Decimal(got or 0)

    def moves(self, kind: str) -> list[tuple[str, Decimal, int | None]]:
        return [
            (r[0], r[1], r[2])
            for r in self.w.admin.execute(
                "select i.name, m.qty_delta, m.value from public.stock_movement m"
                " join public.ingredient i on i.id = m.ingredient_id"
                " where m.tenant_id = %s and m.kind::text = %s order by m.created_at, i.name",
                (self.w.mine.tenant, kind),
            ).fetchall()
        ]


@pytest.fixture
def s(w: World) -> Store:
    return Store(w)


@pytest.fixture
def taco(s: Store) -> UUID:
    """2 pza need 100 ml of salsa and 10 g of chile; tomato 0.02 and chile 0.10 pesos per gram."""
    s.receive(20000)
    s.w.admin.execute(
        "update public.ingredient set default_yield_pct = 80 where id = %s", (UUID(s.tomato),)
    )
    chile = s.ingredient("Chile", unit_cost="0.10")
    adobo, salsa = s.ingredient("Adobo"), s.ingredient("Salsa", "ml")
    s.recipe("ingredient", adobo, "100", (chile, "50", "g"))
    s.recipe("ingredient", salsa, "1000", (s.tomato, "500", "g"), (adobo, "40", "g"))
    dish = s.dish()
    s.recipe("menu_item", dish, "2", (salsa, "100", "ml"), (chile, "10", "g"))
    return dish


# Goods in -----------------------------------------------------------------------------------------


def test_a_receipt_raises_the_stock_and_sets_the_cost_without_iva(s: Store) -> None:
    answer = s.receive(23200, iva=True)
    assert answer.status_code == 201, answer.text
    doc = answer.json()
    assert (doc["status"], doc["capture"], doc["supplier_id"]) == ("confirmed", "manual", None)
    assert (doc["subtotal"], doc["tax"], doc["total"]) == (20000, 3200, 23200)
    (line,) = doc["lines"]
    assert (line["qty"], line["unit"], line["qty_base"]) == ("10", "kg", "10000")
    assert (line["unit_price"], line["line_total"], line["match"]) == ("20", 20000, "matched")
    assert s.on_hand() == 10000 and s.cost() == "0.02"
    assert s.moves("purchase") == [("Jitomate", Decimal(10000), 20000)]
    seen = s.ok("GET", f"/v1/ingredients/{s.tomato}", 200)
    assert seen["buys_with_iva"] is True
    s.receive(20000)
    assert s.ok("GET", f"/v1/ingredients/{s.tomato}", 200)["buys_with_iva"] is False
    assert s.w.audits(UUID(doc["id"])) == ["receipt.recorded"]


def test_the_cents_of_the_iva_add_up_and_the_price_is_rounded_once(s: Store) -> None:
    doc = s.receive(10001, qty="3", iva=True).json()
    assert doc["subtotal"] == 8622 and doc["subtotal"] + doc["tax"] == 10001  # 8621.55...
    assert s.cost() == "0.028739"  # 100.01 / 1.16 / 3000, not 86.22 / 3000 (0.02874)


def test_a_gift_raises_the_stock_and_leaves_the_cost(s: Store) -> None:
    s.receive(20000)
    assert s.receive(0).status_code == 201
    assert s.on_hand() == 20000 and s.cost() == "0.02"


@pytest.mark.parametrize("undone", [[0], [1], [0, 1], [1, 0]])
def test_undoing_either_of_the_days_receipts_leaves_the_right_cost(
    s: Store, undone: list[int]
) -> None:
    s.ok("PATCH", f"/v1/ingredients/{s.tomato}", 200, json={"unit_cost": "0.01"})
    ids = [s.receive(paid).json()["id"] for paid in (20000, 30000)]
    assert s.cost() == "0.03" and s.on_hand() == 20000
    for n in undone:
        back = s.ok("POST", f"/v1/purchases/{ids[n]}/reverse", 200)
        assert (back["reverses_purchase_id"], back["status"]) == (ids[n], "reversed")
    left = {0, 1} - set(undone)
    assert s.cost() == ("0.03" if 1 in left else "0.02" if 0 in left else "0.01")
    assert s.on_hand() == 10000 * len(left)
    again = s.call("POST", f"/v1/purchases/{ids[undone[0]]}/reverse")
    assert error(again)[:2] == (409, "conflict") and s.on_hand() == 10000 * len(left)
    assert again.json()["error"]["message_es"] == "Esta compra ya se deshizo."


def test_undoing_a_receipt_puts_the_iva_box_back(s: Store) -> None:
    def ticked() -> bool:
        return bool(s.ok("GET", f"/v1/ingredients/{s.tomato}", 200)["buys_with_iva"])

    s.receive(11600, iva=True)
    without = s.receive(20000).json()["id"]
    assert not ticked()
    s.ok("POST", f"/v1/purchases/{without}/reverse", 200)
    assert ticked()


def test_an_imported_purchase_with_no_location_is_not_reversed(s: Store) -> None:
    old = s.w.one(
        "insert into public.purchase_doc (tenant_id, kind) values (%s, 'manual') returning id",
        s.w.mine.tenant,
    )
    assert s.call("POST", f"/v1/purchases/{old}/reverse").status_code == 404


def test_what_was_just_paid_wins_over_an_invoice_of_the_same_day(s: Store) -> None:
    s.w.admin.execute(
        "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
        " effective_from, source) values (%s, %s, 0.05, app.price_today(%s), 'cfdi')",
        (s.w.mine.tenant, UUID(s.tomato), s.w.mine.tenant),
    )
    doc = s.receive(20000).json()
    assert s.cost() == "0.02"
    s.ok("POST", f"/v1/purchases/{doc['id']}/reverse", 200)
    assert s.cost() == "0.05"


def test_a_retry_answers_the_same_receipt(s: Store) -> None:
    mine = str(uuid4())
    first = s.receive(20000, id=mine, key="k1")
    assert first.json()["id"] == mine
    assert s.receive(20000, id=mine, key="k1").json() == first.json()
    assert s.receive(20000, id=mine).json() == first.json()
    assert s.on_hand() == 10000


def test_what_a_receipt_refuses(s: Store) -> None:
    w = s.w
    bad: list[dict[str, Any]] = [{"qty": "0"}, {"qty": "-1"}, {"unit": "caja"}]
    for more in bad:
        assert s.receive(100, **more).status_code == 422, more
    salsa = s.ingredient("Salsa", "ml")
    s.recipe("ingredient", salsa, "1000", (s.tomato, "500", "g"))
    prepared = s.receive(100, unit="ml", ingredient_id=salsa)
    assert error(prepared) == (422, "validation_error", ["ingredient_id"])
    assert "preparación" in prepared.json()["error"]["message_es"]
    old = s.ingredient("Viejo")
    s.ok("DELETE", f"/v1/ingredients/{old}", 204)
    assert s.receive(100, ingredient_id=old).status_code == 422
    assert s.receive(100, ingredient_id=str(uuid4())).status_code == 404
    assert s.receive(100, location_id=str(uuid4())).status_code == 404
    here = w.member("manager", locations=[w.loc])
    assert s.receive(100, who=here, location_id=str(w.loc2)).status_code == 404
    there = s.receive(100, location_id=str(w.loc2)).json()["id"]
    assert s.call("POST", f"/v1/purchases/{there}/reverse", here).status_code == 404
    assert s.call("POST", f"/v1/purchases/{there}/reverse", w.other).status_code == 404
    for role in ("kitchen", "cashier"):
        assert s.receive(100, who=w.member(role)).status_code == 403
    assert s.on_hand() == 0 and s.moves("purchase_reversal") == []


# The typed cost -----------------------------------------------------------------------------------


def test_a_typed_cost_is_todays_price_and_null_leaves_it(s: Store) -> None:
    chile = s.ingredient("Chile", unit_cost="0.10")
    assert s.cost(chile) == "0.1" and s.cost() is None
    url = f"/v1/ingredients/{chile}"
    s.ok("PATCH", url, 200, json={"unit_cost": "0.12"})
    s.ok("PATCH", url, 200, json={"unit_cost": None, "category": "Secos"})
    s.ok("PATCH", url, 200, json={"unit_cost": "0.12"})  # the form sends what it was shown
    assert s.cost(chile) == "0.12"
    history = s.ok("GET", f"{url}/price-history", 200)["items"]
    assert [p["unit_price"] for p in history] == ["0.1", "0.12"]
    assert {p["source"] for p in history} == {"manual"}
    assert s.w.audits(UUID(chile)) == ["ingredient.created"] + ["ingredient.updated"] * 2
    assert s.call("PATCH", url, json={"unit_cost": "0"}).status_code == 422
    salsa = s.ingredient("Salsa", "ml")
    s.recipe("ingredient", salsa, "1000", (chile, "100", "g"))
    refused = s.call("PATCH", f"/v1/ingredients/{salsa}", json={"unit_cost": "1"})
    assert error(refused) == (422, "validation_error", ["unit_cost"])


# Waste --------------------------------------------------------------------------------------------


def test_a_dish_thrown_away_takes_what_was_bought_at_any_depth(s: Store, taco: UUID) -> None:
    before = s.on_hand()
    made = s.waste(taco, "4", "pza", "menu_item", note="Se cayó la charola")
    assert made.status_code == 201, made.text
    entry = made.json()
    # 4 pza: 200 ml of salsa (100 g / 0.8 of tomato, 8 g of adobo = 4 g of chile) and 20 g of chile
    assert s.moves("waste") == [
        ("Chile", Decimal(-24), -240), ("Jitomate", Decimal(-125), -250)]  # fmt: skip
    assert (entry["value"], entry["unit"], entry["subject_name"]) == (490, "pza", "Taco")
    assert (entry["source"], entry["subject_kind"]) == ("erp", "menu_item")
    listed = s.ok("GET", f"{WASTE}?location_id={s.w.loc}", 200)["items"]
    assert listed == [entry]
    s.ok("DELETE", f"{WASTE}/{entry['id']}", 204)
    assert s.on_hand() == before
    assert sum(m[2] or 0 for m in s.moves("waste")) == 0
    assert s.ok("GET", f"{WASTE}?location_id={s.w.loc}", 200)["items"] == []
    assert s.call("DELETE", f"{WASTE}/{entry['id']}").status_code == 404
    assert s.w.audits(UUID(entry["id"])) == ["waste.recorded", "waste.undone"]


def test_an_ingredient_is_wasted_as_typed_and_a_preparation_by_its_recipe(
    s: Store, taco: UUID
) -> None:
    assert s.waste(s.tomato, "0.5", "kg").json()["value"] == 1000  # no yield on top
    salsa = s.w.one("select id from public.ingredient where tenant_id = %s and name = 'Salsa'",
                    s.w.mine.tenant)  # fmt: skip
    assert s.waste(salsa, "1", "l").json()["value"] == 1450
    assert s.moves("waste") == [
        ("Jitomate", Decimal(-500), -1000), ("Chile", Decimal(-20), -200),
        ("Jitomate", Decimal(-625), -1250)]  # fmt: skip
    stock = s.ok("GET", f"/v1/inventory/stock?location_id={s.w.loc}", 200)["items"]
    assert [x["name"] for x in stock] == ["Jitomate", "Chile"]


def test_the_kitchen_and_the_cashier_record_waste_and_see_no_cost(s: Store, taco: UUID) -> None:
    for role in ("kitchen", "cashier"):
        who = s.w.member(role)
        made = s.waste(taco, "1", "pza", "menu_item", who=who)
        assert made.status_code == 201 and made.json()["value"] is None, made.text
    kitchen = s.w.member("kitchen", locations=[s.w.loc])
    listed = s.call("GET", f"{WASTE}?location_id={s.w.loc}", kitchen).json()["items"]
    assert len(listed) == 2 and {x["value"] for x in listed} == {None}
    assert s.call("GET", f"{WASTE}?location_id={s.w.loc2}", kitchen).status_code == 404
    assert s.waste(s.tomato, "1", "g", who=kitchen, location_id=str(s.w.loc2)).status_code == 404
    elsewhere = s.waste(s.tomato, "1", "g", location_id=str(s.w.loc2)).json()["id"]
    assert s.call("DELETE", f"{WASTE}/{elsewhere}", kitchen).status_code == 404
    assert s.call("DELETE", f"{WASTE}/{elsewhere}", s.w.other).status_code == 404
    assert s.call("DELETE", f"{WASTE}/{listed[0]['id']}", kitchen).status_code == 204
    assert s.waste(s.tomato, "1", "g", who=s.w.member("waiter")).status_code == 403


def test_what_waste_refuses(s: Store) -> None:
    bare = s.dish()
    no_recipe = s.waste(bare, "1", "pza", "menu_item")
    assert error(no_recipe) == (422, "validation_error", ["subject_id"])
    assert "no tiene receta" in no_recipe.json()["error"]["message_es"]
    s.recipe("menu_item", bare, "1", (s.tomato, "10", "g"))
    assert error(s.waste(bare, "1", "kg", "menu_item"))[2] == ["unit"]
    assert error(s.waste(s.tomato, "1", "g", reason_code="nope"))[2] == ["reason_code"]
    assert s.waste(s.tomato, "1", "g", reason_code="other").status_code == 201
    assert s.waste(s.tomato, "0", "g").status_code == 422
    assert s.waste(s.tomato, "1", "caja").status_code == 422
    assert s.waste(uuid4(), "1", "g").status_code == 404
    assert error(s.waste(s.tomato, "1", "g", photo_file_id=str(uuid4())))[2] == ["photo_file_id"]
    future = s.waste(s.tomato, "1", "g", occurred_at="2999-01-01T00:00:00Z")
    assert error(future)[2] == ["occurred_at"]
    mine = str(uuid4())
    assert (
        s.waste(s.tomato, "2", "g", id=mine).json() == s.waste(s.tomato, "2", "g", id=mine).json()
    )
    assert s.on_hand() == -3  # below zero is allowed


def test_the_waste_of_a_voided_line_is_not_undone_here(s: Store) -> None:
    entry = s.waste(s.tomato, "1", "g").json()["id"]
    a = s.w.admin
    a.execute("set session_replication_role = replica")
    a.execute(
        "update public.waste_entry set source = 'void', order_line_id = %s where id = %s",
        (uuid4(), entry),
    )
    a.execute("set session_replication_role = origin")
    assert error(s.call("DELETE", f"{WASTE}/{entry}"))[:2] == (409, "conflict")
    assert s.on_hand() == -1


def test_waste_pages_newest_first(s: Store) -> None:
    ids = [
        s.waste(s.tomato, "1", "g", occurred_at=f"2026-03-0{n}T18:00:00Z").json()["id"]
        for n in (2, 1, 3)
    ]
    got, cursor = [], ""
    for _ in range(3):
        p = s.ok("GET", f"{WASTE}?location_id={s.w.loc}&limit=1{cursor}", 200)
        got.append(p["items"][0]["id"])
        cursor = f"&cursor={p['next_cursor']}"
    assert got == [ids[2], ids[0], ids[1]] and p["next_cursor"] is None
    one = s.ok("GET", f"{WASTE}?location_id={s.w.loc}&start=2026-03-02&end=2026-03-02", 200)
    assert [x["id"] for x in one["items"]] == [ids[0]]


# Counts -------------------------------------------------------------------------------------------


def _shortage(s: Store) -> int:
    return int(
        s.w.one(
            "select sum(inventory_shortage) from app.income_statement_days(%s, %s,"
            " current_date - 3, current_date + 3)",
            s.w.mine.tenant, [s.w.loc],
        )
    )  # fmt: skip


def _counted_at(s: Store) -> Any:
    items = s.ok("GET", f"/v1/inventory/stock?location_id={s.w.loc}", 200)["items"]
    return next(x["last_counted_at"] for x in items if x["ingredient_id"] == s.tomato)


def test_a_count_makes_the_stock_what_was_typed_and_its_undo_nets_to_zero(s: Store) -> None:
    s.receive(20000)
    first = s.count((s.tomato, [("9.5", "kg"), ("300", "g")]))
    assert first.status_code == 201, first.text
    doc = first.json()
    assert (doc["status"], doc["progress"]) == ("closed", {"total": 1, "counted": 1})
    (line,) = doc["lines"]
    assert (line["name"], line["counted_qty"], len(line["entries"])) == ("Jitomate", "9800", 2)
    assert s.on_hand() == 9800 and _shortage(s) == 400
    expected = s.w.one("select expected_qty from public.stock_count_expected where tenant_id = %s",
                       s.w.mine.tenant)  # fmt: skip
    assert expected == 10000
    at_first = _counted_at(s)
    second = s.count((s.tomato, [("9.8", "kg")])).json()["id"]  # nothing missing: no movement
    assert len(s.moves("count_adjustment")) == 1 and _counted_at(s) > at_first
    s.ok("DELETE", f"/v1/inventory/counts/{second}", 204)
    assert _counted_at(s) == at_first and s.on_hand() == 9800
    s.ok("DELETE", f"/v1/inventory/counts/{doc['id']}", 204)
    assert s.on_hand() == 10000 and _shortage(s) == 0 and _counted_at(s) is None
    assert s.call("DELETE", f"/v1/inventory/counts/{doc['id']}").status_code == 404
    assert s.on_hand() == 10000


def test_what_a_count_refuses(s: Store) -> None:
    w, one = s.w, [("1", "g")]
    salsa = s.ingredient("Salsa", "ml")
    s.recipe("ingredient", salsa, "1000", (s.tomato, "500", "g"))
    field = "lines[1].ingredient_id"
    assert error(s.count((s.tomato, one), (s.tomato, one)))[2] == [field]
    prepared = s.count((s.tomato, one), (salsa, [("1", "ml")]))
    assert error(prepared)[2] == [field]
    assert "preparaciones" in prepared.json()["error"]["message_es"]
    assert error(s.count((str(uuid4()), one)))[2] == ["lines[0].ingredient_id"]
    assert error(s.count((s.tomato, [])))[2] == ["lines[0].entries"]
    assert error(s.count((s.tomato, [("1", "g"), ("1", "caja")])))[2] == [
        "lines[0].entries[1].unit"
    ]
    assert s.on_hand() == 0  # nothing half written
    assert s.count((s.tomato, one), who=w.member("kitchen")).status_code == 403
    here = w.member("manager", locations=[w.loc])
    assert s.count((s.tomato, one), who=here, location_id=str(w.loc2)).status_code == 404
    there = s.count((s.tomato, one), location_id=str(w.loc2)).json()["id"]
    assert s.call("DELETE", f"/v1/inventory/counts/{there}", here).status_code == 404
    mine = str(uuid4())
    first = s.count((s.tomato, one), id=mine)
    assert first.json()["id"] == mine and s.count((s.tomato, one), id=mine).json() == first.json()
    s.w.admin.execute(
        "update public.stock_count set status = 'open', closed_at = null where id = %s", (mine,)
    )
    assert error(s.call("DELETE", f"/v1/inventory/counts/{mine}"))[:2] == (409, "conflict")


# A PIN session, whatever its role, writes none of them -------------------------------------------


def test_the_database_refuses_a_pin_session(s: Store) -> None:
    claims = (
        "select set_config('request.jwt.claims', jsonb_build_object('tenant_id', %s::text,"
        " 'app_user_id', %s::text, 'app_role', 'owner', 'session', %s::text,"
        " 'all_locations', true)::text, true)"
    )
    calls = [f"{f}('{{}}'" for f in ("create_receipt", "create_waste", "create_quick_count")]
    undos = ("reverse_purchase", "undo_waste", "undo_stock_count")
    calls += [f"{f}('{uuid4()}'" for f in undos]
    for session, wanted in (("pin", "42501"), ("account", "P0002")):
        for call in calls:
            assert _state(s, claims, session, call) == wanted, (session, call)


def _state(s: Store, claims: str, session: str, call: str) -> str | None:
    with psycopg.connect(s.w.admin.info.dsn, password="postgres") as c:
        c.execute(claims, (s.w.mine.tenant, s.w.mine.user, session))
        try:
            c.execute(f"select app.{call})")
        except psycopg.Error as exc:
            return exc.sqlstate
    return None
