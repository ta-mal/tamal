"""TM-204: what to order from each supplier, on the real API, against the database, in a tenant of
the tests' own.

Stock and minimums are per location; the supplier is the one of the last purchase that still
stands, and the price is the ingredient's price of record.
"""

from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, world_fixture  # noqa: F401  (the fixture `w`)

pytestmark = pytest.mark.db
URL = "/v1/purchasing/reorder-suggestions"


class Pantry:
    def __init__(self, w: World) -> None:
        self.w = w

    def call(self, method: str, url: str, who: Any = None, **kw: Any) -> Any:
        return self.w.api.request(method, url, headers=self.w.as_(who or self.w.mine), **kw)

    def ok(self, method: str, url: str, status: int = 200, **kw: Any) -> Any:
        answer = self.call(method, url, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def ingredient(
        self,
        name: str,
        low: str | None = "5",
        high: str | None = None,
        *,
        have: str | None = None,
        unit: str = "pza",
        pack: tuple[str, str] | None = None,
        cost: str | None = "2",
        loc: UUID | None = None,
    ) -> str:
        where = loc or self.w.loc
        level = {"location_id": str(where), "min_qty": low, "max_qty": high}
        body: dict[str, Any] = {"name": name, "base_unit": unit, "levels": [level] if low else []}
        if pack:
            body["purchase_units"] = [{"name": pack[0], "qty_base": pack[1], "is_default": True}]
        if cost:
            body["unit_cost"] = cost
        made = str(self.ok("POST", "/v1/ingredients", 201, json=body)["id"])
        if have:
            self.stock(made, have, where)
        return made

    def stock(self, ing: str, qty: str, loc: UUID | None = None) -> None:
        """A movement as the owner of the tables: it can leave any stock, negative too."""
        self.w.admin.execute(
            "insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind,"
            " qty_delta, occurred_at, business_date, source_type, source_id)"
            " values (%s, %s, %s, 'manual_adjustment', %s, now(), current_date, 'adjustment', %s)",
            (self.w.mine.tenant, loc or self.w.loc, UUID(ing), qty, uuid4()),
        )

    def supplier(self, name: str) -> UUID:
        got: UUID = self.w.one(
            "insert into public.supplier (tenant_id, name, kind)"
            " values (%s, %s, 'other') returning id",
            self.w.mine.tenant,
            name,
        )
        return got

    def bought(
        self,
        ing: str,
        supplier: UUID | None,
        day: str,
        *,
        status: str = "confirmed",
        loc: UUID | None = None,
    ) -> None:
        doc = uuid4()
        self.w.admin.execute(
            "insert into public.purchase_doc (id, tenant_id, location_id, supplier_id, kind,"
            " status, document_date) values (%s, %s, %s, %s, 'manual', %s, %s)",
            (doc, self.w.mine.tenant, loc or self.w.loc, supplier, status, day),
        )
        self.w.admin.execute(
            "insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit,"
            " unit_price_net, ingredient_id, qty_base, line_total, match)"
            " values (%s, %s, 'x', 1, 'pza', 1, %s, 1, 100, 'matched')",
            (self.w.mine.tenant, doc, UUID(ing)),
        )

    def get(self, loc: UUID | None = None, who: Any = None) -> Any:
        return self.call("GET", URL, who, params={"location_id": str(loc or self.w.loc)})

    def groups(self, loc: UUID | None = None) -> list[Any]:
        answer = self.get(loc)
        assert answer.status_code == 200, answer.text
        got: list[Any] = answer.json()["groups"]
        return got

    def lines(self, loc: UUID | None = None) -> dict[str, Any]:
        return {x["name"]: x for g in self.groups(loc) for x in g["lines"]}


@pytest.fixture
def p(w: World) -> Pantry:
    return Pantry(w)


def test_what_is_under_its_minimum_goes_up_to_the_maximum(p: Pantry) -> None:
    p.ingredient("Aguacate", "5", "12", have="2")
    p.ingredient("Bolillo", "5", have="2")
    p.ingredient("Chile", "5", "12", have="5")  # at its minimum: not under it
    p.ingredient("Dulce", None, have="1")  # no minimum
    p.ingredient("Elote", "5", "12", have="-3")  # below zero: from nothing, not from -3
    archived = p.ingredient("Fresa", "5", "12")
    p.ok("DELETE", f"/v1/ingredients/{archived}", 204)
    lines = p.lines()
    assert sorted(lines) == ["Aguacate", "Bolillo", "Elote"]
    aguacate = lines["Aguacate"]
    assert (aguacate["on_hand"], aguacate["min_qty"], aguacate["max_qty"]) == ("2", "5", "12")
    assert (aguacate["suggested_qty"], aguacate["suggested_purchase"]) == ("10", None)
    assert (lines["Bolillo"]["suggested_qty"], lines["Bolillo"]["max_qty"]) == ("3", None)
    assert lines["Elote"]["suggested_qty"] == "12"


def test_cans_and_bottles_are_said_in_the_plural(p: Pantry) -> None:
    p.ingredient("Atún", "710", have="1", unit="g", pack=("lata", "355"))
    p.ingredient("Vino", "1500", have="1", unit="ml", pack=("botella", "750"))
    text = p.ok("GET", f"{URL}?location_id={p.w.loc}")["groups"][0]["share_text_es"]
    assert "- 2 latas de Atún (710 g)\n- 2 botellas de Vino (1.5 L)" in text


def test_whole_packs_rounded_up_and_what_they_cost_without_iva(p: Pantry) -> None:
    p.ingredient("Huevo", "5", "12", have="5.5", pack=("caja", "10"))  # not under
    p.ingredient("Limón", "5", "9", have="2", pack=("caja", "10"), cost="1.2345")
    p.ingredient("Sal", "5", "9", have="2", cost=None)
    [group] = p.groups()
    limon, sal = group["lines"]
    assert limon["suggested_qty"] == "7"
    assert limon["suggested_purchase"] == {"qty": "1", "unit_name": "caja"}
    assert (limon["last_unit_price"], limon["estimated_cost"]) == ("1.2345", 1235)  # 10 x 1.2345
    assert (sal["last_unit_price"], sal["estimated_cost"]) == (None, None)
    assert group["estimated_total"] == 1235
    assert (group["supplier_id"], group["supplier_name"]) == (None, None)
    tenant = p.w.one("select name from public.tenant where id = %s", p.w.mine.tenant)
    assert group["share_text_es"] == (
        f"Hola, te hago un pedido para {tenant}:\n\n"
        "- 1 caja de Limón (10 pza)\n- 7 pza de Sal\n\nGracias."
    )


def test_no_purchases_is_one_group_without_supplier_and_nothing_low_is_no_group(p: Pantry) -> None:
    assert p.groups() == []
    p.ingredient("Sal", have="1")
    assert [g["supplier_id"] for g in p.groups()] == [None]


def test_the_supplier_is_the_last_purchase_that_stands(p: Pantry) -> None:
    a, b = p.supplier("Abarrotes"), p.supplier("Bodega")
    salt = p.ingredient("Sal")
    rice = p.ingredient("Arroz")
    p.ingredient("Té")
    p.bought(salt, a, "2026-12-01")
    p.bought(salt, b, "2026-12-05", status="reversed")  # cancelled
    p.bought(salt, b, "2026-12-06", status="draft")  # not yet
    p.bought(salt, None, "2026-12-07")  # says nothing of who sells it
    p.bought(rice, a, "2026-12-01")
    p.bought(rice, b, "2026-12-03")
    groups = p.groups()
    assert [(g["supplier_name"], [x["name"] for x in g["lines"]]) for g in groups] == [
        ("Abarrotes", ["Sal"]),
        ("Bodega", ["Arroz"]),
        (None, ["Té"]),
    ]


def test_its_own_supplier_comes_before_the_last_purchase_and_an_archived_one_never(
    p: Pantry,
) -> None:
    """TM-2070: an order to an archived supplier is refused, so it is never proposed."""
    a, b, c = p.supplier("Abarrotes"), p.supplier("Bodega"), p.supplier("Central")
    salt, rice = p.ingredient("Sal"), p.ingredient("Arroz")
    for made in (salt, rice):
        p.bought(made, a, "2026-12-01")
        p.bought(made, b, "2026-12-05")
    now = p.ok("GET", f"/v1/ingredients/{salt}")
    own = {"version": now["version"], "default_supplier_id": str(c)}
    p.ok("PATCH", f"/v1/ingredients/{salt}", json=own)

    def sold() -> dict[str, str | None]:
        return {x["name"]: g["supplier_name"] for g in p.groups() for x in g["lines"]}

    assert sold() == {"Sal": "Central", "Arroz": "Bodega"}
    p.ok("DELETE", f"/v1/suppliers/{c}", 204)
    assert sold() == {"Sal": "Bodega", "Arroz": "Bodega"}
    p.ok("DELETE", f"/v1/suppliers/{b}", 204)
    assert sold() == {"Sal": "Abarrotes", "Arroz": "Abarrotes"}
    p.ok("DELETE", f"/v1/suppliers/{a}", 204)
    assert sold() == {"Sal": None, "Arroz": None}


def test_a_cancelled_receipt_leaves_neither_its_supplier_nor_its_price(p: Pantry) -> None:
    salt = p.ingredient("Sal", unit="g", cost="0.01", low="5000")
    body = {"location_id": str(p.w.loc), "ingredient_id": salt, "qty": "1", "unit": "kg",
            "paid": 5000, "includes_iva": False}  # fmt: skip
    made = p.ok("POST", "/v1/inventory/receipts", 201, json=body)
    assert p.lines()["Sal"]["last_unit_price"] == "0.05"
    p.w.admin.execute(
        "update public.purchase_doc set supplier_id = %s where id = %s",
        (p.supplier("Abarrotes"), UUID(made["id"])),
    )
    assert [g["supplier_name"] for g in p.groups()] == ["Abarrotes"]
    p.ok("POST", f"/v1/purchases/{made['id']}/reverse")
    assert p.lines()["Sal"]["last_unit_price"] == "0.01"
    assert [g["supplier_name"] for g in p.groups()] == [None]


def test_this_branch_s_own_supplier_comes_first(p: Pantry) -> None:
    salt = p.ingredient("Sal")
    p.bought(salt, p.supplier("Aquí"), "2026-12-01")
    p.bought(salt, p.supplier("Allá"), "2026-12-09", loc=p.w.loc2)
    assert [g["supplier_name"] for g in p.groups()] == ["Aquí"]


def test_each_location_has_its_own_minimum_and_stock(p: Pantry) -> None:
    p.ingredient("Sal", "5", "8", have="1", loc=p.w.loc2)
    assert p.groups(p.w.loc) == []
    assert p.lines(p.w.loc2)["Sal"]["suggested_qty"] == "7"


def test_only_who_reads_purchases_and_only_their_own(p: Pantry) -> None:
    p.ingredient("Sal", have="1")
    assert p.get(who=p.w.member("kitchen")).status_code == 403
    assert p.get(who=p.w.member("cashier")).status_code == 403
    assert p.get(who=p.w.other).status_code == 404  # another tenant's location
    limited = p.w.member("manager", locations=[p.w.loc2])
    assert p.get(who=limited).status_code == 404
    assert p.get(p.w.loc2, who=limited).status_code == 200
