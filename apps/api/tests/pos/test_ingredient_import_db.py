"""TM-186: ingredients and recipes from a spreadsheet on the real API, in the tests' own tenant.

The file is the template with rows written over its examples. What is saved must be what the typed
routes would have saved, all of it or nothing, and the undo must leave the tenant as it was.
"""

import io
from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, world_fixture  # noqa: F401  (the fixture `w`)
from menu_rig import error
from openpyxl import load_workbook

from mermia_api.v1.pin_tokens import TOKEN_PREFIX

pytestmark = pytest.mark.db
URL = "/v1/ingredients/import"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
KEPT = ("ingredient", "ingredient_location", "ingredient_price", "recipe", "recipe_line",
        "dish_cost_snapshot", "ingredient_import")  # fmt: skip


def ing(row: int, name: str, unit: str = "kg", cost: str = "10", **more: Any) -> dict[str, Any]:
    return {"row": row, "name": name, "unit": unit, "cost": cost, **more}


def line(row: int, dish: str, name: str, qty: str, unit: str = "g") -> dict[str, Any]:
    return {"row": row, "dish": dish, "ingredient": name, "qty": qty, "unit": unit}


class Import:
    def __init__(self, w: World) -> None:
        self.w = w
        self.limon = self.post("/v1/ingredients", {
            "name": "Limón", "base_unit": "g", "unit_cost": "0.03", "yield_pct": "50",
            "levels": [{"location_id": str(w.loc), "min_qty": "7"}]})["id"]  # fmt: skip
        self.taco, self.torta = self.dish("Taco"), self.dish("Torta")

    def call(self, method: str, url: str, who: Any = None, **kw: Any) -> Any:
        headers = {**self.w.as_(who or self.w.mine), **kw.pop("headers", {})}
        return self.w.api.request(method, url, headers=headers, **kw)

    def post(self, url: str, body: Any) -> Any:
        made = self.call("POST", url, json=body)
        assert made.status_code == 201, made.text
        return made.json()

    def dish(self, name: str, tenant: UUID | None = None) -> UUID:
        got: UUID = self.w.one(
            "insert into public.menu_item (tenant_id, name) values (%s, %s) returning id",
            tenant or self.w.mine.tenant, name,
        )  # fmt: skip
        if tenant is None:
            self.w.admin.execute(
                "insert into public.menu_item_price (tenant_id, location_id, menu_item_id,"
                " price_gross, effective_from) values (%s, %s, %s, 11600, '2026-01-01')",
                (self.w.mine.tenant, self.w.loc, got),
            )
        return got

    def recipe(self, dish: UUID, ingredient: str, qty: str) -> str:
        return str(self.post("/v1/recipes", {
            "target_kind": "menu_item", "target_id": str(dish), "yield_qty": "1",
            "lines": [{"ingredient_id": ingredient, "qty": qty, "unit": "g"}]})["id"])  # fmt: skip

    def save(self, ingredients: Any = (), recipes: Any = (), who: Any = None, key: str = "",
             loc: UUID | None = None) -> Any:  # fmt: skip
        body = {"location_id": str(loc or self.w.loc),
                "draft": {"ingredients": list(ingredients), "recipes": list(recipes)}}  # fmt: skip
        return self.call(
            "POST", URL, who, json=body, headers={"Idempotency-Key": key} if key else {}
        )

    def saved(self, ingredients: Any = (), recipes: Any = ()) -> str:
        made = self.save(ingredients, recipes)
        assert made.status_code == 201, made.text
        return str(made.json()["id"])

    def undo(self, id: str, status: int = 204, who: Any = None) -> str:
        answer = self.call("DELETE", f"{URL}/{id}", who)
        assert answer.status_code == status, answer.text
        return "" if status == 204 else str(answer.json()["error"]["message_es"])

    def books(self) -> dict[str, list[Any]]:
        """Every row the import may touch, without the clock of an update nor its count."""
        return {
            t: [r[0] for r in self.w.admin.execute(
                f"select to_jsonb(x) - '{{updated_at,version,id,created_at}}'::text[] from"
                f" public.{t} x where tenant_id = %s order by 1", (self.w.mine.tenant,)).fetchall()]
            for t in KEPT
        }  # fmt: skip

    def of(self, name: str) -> Any:
        items = self.call("GET", "/v1/ingredients").json()["items"]
        return next(i for i in items if i["name"] == name)

    def dish_cost(self, dish: UUID) -> Any:
        return self.w.one("select cost from public.dish_cost_snapshot where menu_item_id = %s"
                          " order by date desc limit 1", dish)  # fmt: skip


@pytest.fixture
def m(w: World) -> Import:
    return Import(w)


BOTH: tuple[Any, Any] = (
    [ing(6, "Jitomate", cost="20", min_qty="5", yield_pct="80"),
     ing(7, "limon", cost="40", use_file_cost=True)],
    [line(6, "taco", "JITOMATE", "0.1", "kg"), line(7, "Taco", "Limon", "10"),
     line(8, "Torta", "Jitomate", "40")],
)  # fmt: skip


def test_the_filled_template_goes_all_the_way(m: Import) -> None:
    got = m.call("GET", f"{URL}/template", m.w.member("kitchen"))
    assert got.status_code == 200 and got.headers["content-type"] == XLSX
    wb = load_workbook(io.BytesIO(got.content))
    assert [c.value for c in wb["Listas"]["A"]] == ["Taco", "Torta"]
    tomato: tuple[Any, ...] = ("Jitomate", "kg", 22.5, 5, 90)
    for column, value in enumerate(tomato, start=1):
        wb["Insumos"].cell(6, column).value = value
    taco: tuple[Any, ...] = ("Taco", "Jitomate", 60, "caja")
    for column, value in enumerate(taco, start=1):
        wb["Recetas"].cell(6, column).value = value
    out = io.BytesIO()
    wb.save(out)
    before = m.books()
    read = m.call("POST", f"{URL}/read", files={"file": ("a.xlsx", out.getvalue(), XLSX)})
    assert read.status_code == 200, read.text
    body, keys = read.json(), ("sheet", "row", "field", "code", "value")
    assert [tuple(p[k] for k in keys) for p in body["problems"]] == [
        ("recipes", 6, "unit", "unknown_unit", "caja")]  # fmt: skip
    draft = body["draft"]
    refused = m.save(draft["ingredients"], draft["recipes"])
    assert error(refused) == (422, "validation_error", ["recipes[6].unit"])
    assert "No se guardó nada" in refused.json()["error"]["message_es"]
    assert m.books() == before
    draft["recipes"][0]["unit"] = "g"
    again = m.call("POST", f"{URL}/check", json=draft).json()
    assert (again["problems"], again["new_ingredients"], again["recipes"]) == ([], 1, 1)
    assert m.books() == before
    m.saved(draft["ingredients"], draft["recipes"])
    assert m.dish_cost(m.taco) == 150  # 60 g / 0.9 at 0.0225 pesos


def test_what_is_saved_is_what_typing_it_saves(m: Import) -> None:
    made = m.save(*BOTH)
    assert made.status_code == 201, made.text
    counts = {k: v for k, v in made.json().items() if k != "id"}
    assert counts == {"new_ingredients": 1, "changed_ingredients": 1, "recipes": 2}
    tomato, limon = m.of("Jitomate"), m.of("Limón")
    assert (tomato["base_unit"], tomato["yield_pct"], tomato["current_cost"]) == ("g", "80", "0.02")
    assert [(x["location_id"], x["min_qty"]) for x in tomato["levels"]] == [
        (str(m.w.loc), "5000")]  # fmt: skip
    assert (limon["yield_pct"], limon["current_cost"], limon["levels"][0]["min_qty"]) == (
        "50", "0.04", "7")  # fmt: skip
    # 100 g / 0.8 at 0.02 and 10 g / 0.5 at 0.04
    assert (m.dish_cost(m.taco), m.dish_cost(m.torta)) == (330, 100)
    prices = m.w.admin.execute(
        "select source::text, entered_by from public.ingredient_price where source_ref = %s",
        (f"import:{made.json()['id']}",),
    ).fetchall()
    assert prices == [("manual", m.w.mine.user)] * 2
    (recipe,) = m.call("GET", f"/v1/recipes?target_id={m.taco}").json()["items"]
    assert [(x["qty"], x["unit"]) for x in recipe["lines"]] == [("0.1", "kg"), ("10", "g")]
    assert m.w.audits(UUID(tomato["id"])) == ["ingredient.created"]
    assert m.w.audits(UUID(recipe["id"])) == ["recipe.created"]
    assert m.w.audits(UUID(made.json()["id"])) == ["ingredients.imported"]
    # the same file again changes nothing
    again = m.save(*BOTH).json()
    assert (again["new_ingredients"], again["changed_ingredients"], again["recipes"]) == (0, 0, 0)


def test_a_cost_not_asked_for_stays_and_a_changed_one_moves_the_other_dishes(m: Import) -> None:
    m.recipe(m.torta, m.limon, "100")
    row = ing(6, "LIMÓN", cost="60")
    m.saved([row])
    assert (m.of("Limón")["current_cost"], m.dish_cost(m.torta)) == ("0.03", 600)
    made = m.saved([{**row, "use_file_cost": True}])
    assert (m.of("Limón")["current_cost"], m.dish_cost(m.torta)) == ("0.06", 1200)
    m.undo(made)
    assert (m.of("Limón")["current_cost"], m.dish_cost(m.torta)) == ("0.03", 600)


def test_the_check_names_the_recipes_it_would_replace(m: Import) -> None:
    m.recipe(m.taco, m.limon, "5")
    rows = [line(6, "taco", "Limón", "6"), line(7, "Torta", "Limón", "6")]

    def replaced() -> Any:
        body = {"ingredients": [], "recipes": rows}
        return m.call("POST", f"{URL}/check", json=body).json()["replaced_recipes"]

    assert replaced() == ["Taco"]
    m.saved([], rows)
    assert replaced() == []


def test_a_menu_name_with_a_control_character(m: Import) -> None:
    m.dish("Sope\x0bdoble")
    got = m.call("GET", f"{URL}/template")
    assert got.status_code == 200, got.text
    assert "Sope doble" in [c.value for c in load_workbook(io.BytesIO(got.content))["Listas"]["A"]]
    m.saved([], [line(6, "Sope doble", "Limón", "6")])


def test_a_retry_with_the_same_key_imports_once(m: Import) -> None:
    first = m.save(*BOTH, key="k")
    assert m.save(*BOTH, key="k").json() == first.json()
    assert m.w.one("select count(*) from public.ingredient_import where tenant_id = %s",
                   m.w.mine.tenant) == 1  # fmt: skip
    assert error(m.save([ing(6, "Otro")], key="k"))[:2] == (409, "idempotency_conflict")


# Undo ---------------------------------------------------------------------------------------------


def test_undo_leaves_everything_as_it_was(m: Import) -> None:
    """The taco had two versions, the last one from today (so the import closes it the same day);
    the torta had none."""
    m.recipe(m.taco, m.limon, "5")
    m.w.admin.execute(
        "update public.recipe set effective_from = effective_from - 9 where menu_item_id = %s",
        (m.taco,),
    )
    m.recipe(m.taco, m.limon, "8")
    before = m.books()
    made = m.saved(*BOTH)
    assert m.books() != before
    m.undo(made)
    assert m.books() == before
    assert m.undo(made, 404)
    assert m.w.audits(UUID(made)) == ["ingredients.imported", "ingredients.import_undone"]
    m.undo(m.saved(*BOTH))  # and it can be done again
    assert m.books() == before


def test_two_imports_are_undone_last_first(m: Import) -> None:
    before = m.books()
    one = m.saved(*BOTH)
    between = m.books()
    two = m.saved([], [line(6, "Torta", "Jitomate", "50")])
    m.undo(one, 409)
    m.undo(two)
    assert m.books() == between
    m.undo(one)
    assert m.books() == before


def _patch(which: str, **change: Any) -> Any:
    return lambda m: m.call("PATCH", f"/v1/ingredients/{m.of(which)['id']}", json=change)


def _receive(m: Import) -> Any:
    return m.call("POST", "/v1/inventory/receipts", json={
        "location_id": str(m.w.loc), "ingredient_id": m.of("Jitomate")["id"], "qty": "1",
        "unit": "kg", "paid": 0, "includes_iva": False})  # fmt: skip


def _count(m: Import) -> Any:
    return m.call("POST", "/v1/inventory/quick-counts", json={
        "location_id": str(m.w.loc), "lines": [{"ingredient_id": m.of("Jitomate")["id"],
        "entries": [{"qty": "0", "unit": "g"}]}]})  # fmt: skip


def _waste(m: Import) -> Any:
    return m.call("POST", "/v1/inventory/waste", json={
        "location_id": str(m.w.loc), "subject_kind": "menu_item", "subject_id": str(m.torta),
        "qty": "1", "unit": "pza", "reason_code": "other"})  # fmt: skip


def _recipe(m: Import) -> Any:
    m.recipe(m.torta, m.limon, "3")


def _other_dish(m: Import) -> Any:
    m.recipe(m.dish("Sope"), m.of("Jitomate")["id"], "3")


def _sale(m: Import, dish: UUID | None = None) -> Any:
    """A line of the dish, before the job takes it from stock."""
    order, check = uuid4(), uuid4()
    a, who = m.w.admin, (m.w.mine.tenant, m.w.loc)
    a.execute(
        """insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel,
             status, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
           values (%s, %s, %s, current_date, 'T-186', 'dine_in', 'open', now(), gen_random_uuid(),
                   gen_random_uuid(), gen_random_uuid(), now(), 0)""", (order, *who))  # fmt: skip
    a.execute("insert into public.pos_check (id, tenant_id, location_id, order_id, seq)"
              " values (%s, %s, %s, %s, 1)", (check, *who, order))  # fmt: skip
    a.execute(
        """insert into public.pos_order_line (tenant_id, location_id, order_id, check_id, id,
             menu_item_id, name, qty, price, tax_rate, created_at_device, created_by, device_id,
             sent_at, gross, discount_total, net, tax)
           values (%s, %s, %s, %s, gen_random_uuid(), %s, 'Torta', 1, 100, 0.16, now(),
                   gen_random_uuid(), gen_random_uuid(), now(), 100, 0, 100, 14)""",
        (*who, order, check, dish or m.torta))  # fmt: skip


@pytest.mark.parametrize("prepared", [False, True])
def test_a_dish_sold_with_an_imported_cost_keeps_the_import(m: Import, prepared: bool) -> None:
    """Whether or not the job took the sale from stock yet, also through a preparation."""
    sope, used = m.dish("Sope"), m.limon
    if prepared:
        used = str(m.w.one(
            "insert into public.ingredient (tenant_id, name, base_unit, is_prepared)"
            " values (%s, 'Salsa', 'g', true) returning id", m.w.mine.tenant))  # fmt: skip
        made = m.w.one(
            "insert into public.recipe (tenant_id, produces_ingredient_id, recipe_version,"
            " yield_qty, status) values (%s, %s, 1, 100, 'confirmed') returning id",
            m.w.mine.tenant, used)  # fmt: skip
        m.w.admin.execute(
            "insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, qty, unit,"
            " qty_base) values (%s, %s, %s, 100, 'g', 100)",
            (m.w.mine.tenant, made, m.limon),
        )
    m.recipe(sope, used, "10")
    made = m.saved([ing(6, "Limón", cost="40", use_file_cost=True)])
    _sale(m, m.torta)  # does not use it
    m.undo(made)
    made = m.saved([ing(6, "Limón", cost="40", use_file_cost=True)])
    _sale(m, sope)
    m.undo(made, 409)


def test_an_old_sale_changed_later_does_not_keep_the_import(m: Import) -> None:
    _sale(m)
    before = m.books()
    made = m.saved(*BOTH)
    m.w.admin.execute(
        "update public.pos_order_line set updated_at = now() where menu_item_id = %s", (m.torta,)
    )
    m.undo(made)
    assert m.books() == before


@pytest.mark.parametrize(
    "use",
    [
        _patch("Jitomate", name="Tomate"),
        _patch("Jitomate", unit_cost="0.5"),
        _patch("Limón", unit_cost="0.5"),
        _receive,
        _count,
        _waste,
        _recipe,
        _other_dish,
        _sale,
    ],
)
def test_once_used_or_edited_it_stays(m: Import, use: Any) -> None:
    made = m.saved(*BOTH)
    answer = use(m)
    assert answer is None or answer.status_code in (200, 201), answer.text
    before = m.books()
    assert "Ya no se puede deshacer" in m.undo(made, 409)
    assert m.books() == before


# Who ----------------------------------------------------------------------------------------------


def test_who_may_not(m: Import) -> None:
    w = m.w
    made, before = m.saved(*BOTH), m.books()
    draft = {"ingredients": [ing(6, "Sal")], "recipes": []}
    here = w.member("manager", locations=[w.loc])  # an ingredient is the same at every location
    for who in (w.member("kitchen"), w.member("cashier"), here):
        assert m.call("POST", f"{URL}/check", who, json=draft).status_code == 403
        assert m.save(draft["ingredients"], who=who).status_code == 403
        m.undo(made, 403, who)
    assert m.call("GET", f"{URL}/template", w.member("cashier")).status_code == 403
    m.undo(made, 404, w.other)
    assert m.save([ing(6, "Sal")], loc=uuid4()).status_code == 404
    assert m.save([ing(6, "Sal")], who=w.other).status_code == 404  # not its location
    pin = {"Authorization": f"Bearer {TOKEN_PREFIX}x"}  # refused by its shape, before a lookup
    assert m.w.api.post(f"{URL}/check", json=draft, headers=pin).status_code == 403
    assert error(m.save())[:2] == (422, "validation_error")
    assert m.books() == before


def test_another_tenants_names_are_unknown(m: Import) -> None:
    m.dish("Secreto", m.w.other.tenant)
    found = m.call("POST", f"{URL}/check", json={
        "ingredients": [], "recipes": [line(6, "Secreto", "Limón", "1")]}).json()  # fmt: skip
    assert [p["code"] for p in found["problems"]] == ["unknown_dish"]
    theirs = m.call("POST", f"{URL}/check", m.w.other, json={
        "ingredients": [], "recipes": [line(6, "Secreto", "Limón", "1")]}).json()  # fmt: skip
    assert [p["code"] for p in theirs["problems"]] == ["unknown_ingredient"]


def test_a_file_that_is_not_the_template_is_422(m: Import) -> None:
    def send(data: bytes) -> Any:
        return m.call("POST", f"{URL}/read", files={"file": ("a.xlsx", data, XLSX)})

    assert "no es la plantilla" in send(b"hola").json()["error"]["message_es"]
    big = send(b"0" * (6 * 1024 * 1024))
    assert error(big)[:2] == (422, "validation_error")
    assert "5 MB" in big.json()["error"]["message_es"]
