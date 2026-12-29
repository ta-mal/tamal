"""TM-2056: every expense category has a color of the palette, against the database."""

from pathlib import Path
from typing import Any

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)

from tamal_contracts.common import PaletteColor

pytestmark = pytest.mark.db

CATS = "/v1/finance/expense-categories"
PALETTE = [c.value for c in PaletteColor]
MIGRATION = (
    Path(__file__).parents[4] / "supabase/migrations/20261230102056_expense_category_colors.sql"
)


def rows(w: World, columns: str) -> list[tuple[Any, ...]]:
    return w.admin.execute(
        f"select {columns} from public.expense_category where tenant_id = %s"
        " order by is_active desc, created_at, id",
        (w.mine.tenant,),
    ).fetchall()


def test_the_migration_colors_the_categories_there_are_and_changes_nothing_else(w: World) -> None:
    kept = "id, name, kind, is_active, version, created_at, updated_at"
    w.admin.execute(
        "insert into public.expense_category (tenant_id, name, kind, is_active) values"
        " (%(t)s, 'Publicidad', 'variable', false), (%(t)s, 'Local', 'fixed', true)",
        {"t": w.mine.tenant},
    )
    with w.admin.transaction(force_rollback=True):
        w.admin.execute("drop function app.expense_category_color() cascade")
        w.admin.execute("drop type app.palette_color cascade")  # and the column with it
        before = rows(w, kept)
        w.admin.execute(MIGRATION.read_text())
        assert rows(w, kept) == before
        assert [r[0] for r in rows(w, "color::text")] == [*PALETTE, "naranja", "lila"]


def test_a_category_made_without_a_color_gets_the_first_free_one_then_repeats(w: World) -> None:
    h = w.as_(w.mine)

    def make(**body: Any) -> str:
        r = w.api.post(CATS, json=body, headers=h)
        assert r.status_code == 201, r.text
        color: str = r.json()["color"]
        return color

    w.admin.execute("delete from public.expense_category where tenant_id = %s", (w.mine.tenant,))
    assert make(name="Elegido", color="lila") == "lila"
    free = [c for c in PALETTE if c != "lila"]
    assert [make(name=f"Tipo {n}") for n in range(9)] == free
    assert make(name="Once") == "naranja", "the ten are used: one repeats"
    assert make(name="Repetido", color="gris") == "gris", "two categories may share a color"


def test_a_color_changes_with_its_audit_and_one_outside_the_list_is_422(w: World) -> None:
    h, url = w.as_(w.mine), f"{CATS}/{w.cat('Renta')}"
    r = w.api.patch(url, json={"color": "gris", "version": 1}, headers=h)
    assert (r.status_code, r.json()["color"], r.json()["version"]) == (200, "gris", 2)
    after = w.one("select after from public.audit_log where entity_id = %s", w.cat("Renta"))
    assert after == {"color": "gris"}
    before = rows(w, "id, name, color::text, version")
    for color in ("verde", "#F7BF8A", "", None):
        bad = w.api.patch(url, json={"color": color}, headers=h)
        assert (bad.status_code, bad.json()["error"]["code"]) == (422, "validation_error"), color
    assert w.api.post(CATS, json={"name": "Nuevo", "color": "verde"}, headers=h).status_code == 422
    assert rows(w, "id, name, color::text, version") == before
    stale = w.api.patch(url, json={"color": "azul", "version": 1}, headers=h)
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "version_conflict")


def test_a_manager_gets_403_and_another_restaurant_sees_and_changes_nothing(w: World) -> None:
    url = f"{CATS}/{w.cat('Renta')}"
    manager = w.member("manager")
    before = rows(w, "id, name, color::text, version")
    for body in ({"color": "gris"}, {"name": "Local"}):
        assert w.api.patch(url, json=body, headers=w.as_(manager)).status_code == 403
        assert w.api.patch(url, json=body, headers=w.as_(w.other)).status_code == 404
    assert rows(w, "id, name, color::text, version") == before
    theirs = w.api.get(CATS, headers=w.as_(w.other)).json()
    assert w.api.patch(url, json={"color": "gris"}, headers=w.as_(w.mine)).status_code == 200
    assert w.api.get(CATS, headers=w.as_(w.other)).json() == theirs


def test_sin_categoria_keeps_its_name_and_stays_active_but_its_color_changes(w: World) -> None:
    h, url = w.as_(w.mine), f"{CATS}/{w.cat('Sin categoría')}"
    for body in ({"name": "Varios"}, {"is_active": False}, {"color": "gris", "name": "Varios"}):
        r = w.api.patch(url, json=body, headers=h)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "conflict"), body
        assert "no se puede renombrar ni desactivar" in r.json()["error"]["message_es"]
    # a form that sends every field, with only the color changed
    form = {"name": "Sin categoría", "kind": "variable", "is_active": True, "color": "gris"}
    ok = w.api.patch(url, json=form, headers=h)
    assert (ok.status_code, ok.json()["color"], ok.json()["version"]) == (200, "gris", 2)


def test_no_inactive_category_takes_the_name_sin_categoria(w: World) -> None:
    h = w.as_(w.mine)
    w.admin.execute("delete from public.expense_category where id = %s", (w.cat("Sin categoría"),))
    url = f"{CATS}/{w.cat('Renta')}"
    taken = {"name": "Sin categoría"}
    both = w.api.patch(url, json={**taken, "is_active": False}, headers=h)
    assert (both.status_code, both.json()["error"]["code"]) == (409, "conflict")
    assert w.api.patch(url, json={"is_active": False}, headers=h).status_code == 200
    assert w.api.patch(url, json=taken, headers=h).status_code == 409, "it is inactive already"
    assert w.api.patch(url, json={**taken, "is_active": True}, headers=h).status_code == 200
