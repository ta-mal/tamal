"""TM-1378: every restaurant has the variable expense category "Comisiones de apps de entrega", once.

The new restaurant's starter set is `app.seed_expense_categories`; the restaurants that exist get it from the migration's
backfill, which is run here from its file (twice). Everything is rolled back."""

# ruff: noqa: E501

from pathlib import Path
from typing import Any

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)

pytestmark = pytest.mark.db

NAME = "Comisiones de apps de entrega"
MIGRATION = (
    Path(__file__).parents[4]
    / "supabase/migrations/20261222140000_delivery_commission_category.sql"
)


def categories(w: World) -> list[tuple[Any, ...]]:
    return w.admin.execute(
        "select name, kind::text from public.expense_category where tenant_id = %s"
        " and lower(name) = lower(%s)",
        (w.mine.tenant, NAME),
    ).fetchall()


def test_a_new_restaurant_has_it_as_a_variable_cost(w: World) -> None:
    assert categories(w) == [(NAME, "variable")]


@pytest.mark.parametrize(
    ("own", "expected"),
    [
        (None, [(NAME, "variable")]),
        ((NAME, "fixed"), [(NAME, "fixed")]),
        (
            ("COMISIONES de apps de entrega", "variable"),
            [("COMISIONES de apps de entrega", "variable")],
        ),
    ],
    ids=["none yet", "its own", "its own in other capitals"],
)
def test_an_existing_restaurant_gets_it_once_and_keeps_its_own(
    w: World, own: tuple[str, str] | None, expected: list[tuple[str, str]]
) -> None:
    # as before the migration: no such category, or the restaurant's own; a default it deleted stays deleted
    w.admin.execute(
        "delete from public.expense_category where tenant_id = %s and name in (%s, 'Limpieza')",
        (w.mine.tenant, NAME),
    )
    if own:
        w.admin.execute(
            "insert into public.expense_category (tenant_id, name, kind) values (%s, %s, %s)",
            (w.mine.tenant, *own),
        )
    with w.admin.transaction(force_rollback=True):
        w.admin.execute(MIGRATION.read_text())
        w.admin.execute(MIGRATION.read_text())
        assert categories(w) == expected
        limpieza = w.admin.execute(
            "select count(*) from public.expense_category where tenant_id = %s and name = 'Limpieza'",
            (w.mine.tenant,),
        ).fetchone()
        assert limpieza == (0,)


def test_an_expense_in_it_is_in_the_statement_under_its_name(w: World) -> None:
    h = w.as_(w.mine)
    made = w.api.post(
        "/v1/finance/expenses",
        headers=h,
        json={
            "location_id": str(w.loc),
            "category_id": str(w.cat(NAME)),
            "amount": 45000,
            "payment_method": "transfer",
        },
    )
    assert made.status_code == 201, made.text
    day = made.json()["business_date"]
    lines = w.api.get(
        "/v1/finance/income-statement",
        headers=h,
        params={"start": day, "end": day, "location_id": str(w.loc)},
    ).json()["total"]["lines"]
    assert [(c["name"], c["amount"]) for c in lines["expenses_by_category"]] == [(NAME, 45000)]
    assert (lines["expenses"], lines["net_profit"]) == (45000, -45000)
