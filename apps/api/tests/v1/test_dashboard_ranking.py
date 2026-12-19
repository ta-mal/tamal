"""TM-1112: the dashboard's best and worst dishes (pure ranking, no database)."""

from decimal import Decimal
from uuid import uuid4

from mermia_api.v1.dashboard import DishRow, rank_dishes


def dish(name: str, net: int, cost: int, *, recipe: bool = True, units: str = "1") -> DishRow:
    return DishRow(uuid4(), name, Decimal(units), net, cost, recipe)


def names(items: list) -> list[str]:  # type: ignore[type-arg]
    return [i.name for i in items]


def test_top_is_highest_margin_first_and_bottom_lowest_first() -> None:
    rows = [dish("B", 1000, 400), dish("A", 2000, 500), dish("C", 500, 300)]  # margins 600 1500 200
    top, bottom = rank_dishes(rows)
    assert names(top) == ["A", "B", "C"]
    assert names(bottom) == ["C", "B", "A"]
    assert (top[0].margin, str(top[0].food_cost_pct)) == (1500, "25.0000")


def test_ties_are_ordered_by_name() -> None:
    top, bottom = rank_dishes([dish("Zeta", 1000, 1), dish("Alfa", 1000, 1), dish("Beta", 1000, 1)])
    assert names(top) == names(bottom) == ["Alfa", "Beta", "Zeta"]


def test_only_five_each_way() -> None:
    rows = [dish(f"D{n}", 1000 + n * 100, 1) for n in range(8)]
    top, bottom = rank_dishes(rows)
    assert names(top) == ["D7", "D6", "D5", "D4", "D3"]
    assert names(bottom) == ["D0", "D1", "D2", "D3", "D4"]


def test_a_dish_without_a_recipe_has_no_margin_and_never_leads() -> None:
    top, bottom = rank_dishes([dish("Sin", 9000, 0, recipe=False), dish("Con", 100, 50)])
    assert names(top) == ["Con"]
    assert names(bottom) == [
        "Con",
        "Sin",
    ]  # after the ones with a margin, because fewer than 5 have one
    assert (bottom[1].margin, bottom[1].food_cost_pct) == (None, None)


def test_dishes_without_a_recipe_do_not_fill_bottom_when_five_have_a_margin() -> None:
    rows = [dish(f"R{n}", 1000, 100 * n) for n in range(5)] + [dish("Sin", 1, 0, recipe=False)]
    _, bottom = rank_dishes(rows)
    assert "Sin" not in names(bottom) and len(bottom) == 5


def test_no_recipe_dishes_fill_up_to_five_by_name() -> None:
    rows = [dish("Con", 1000, 100)] + [dish(n, 1, 0, recipe=False) for n in "EDCBAF"]
    _, bottom = rank_dishes(rows)
    assert names(bottom) == ["Con", "A", "B", "C", "D"]


def test_fewer_than_five_dishes_and_none_at_all() -> None:
    assert rank_dishes([]) == ([], [])
    top, bottom = rank_dishes([dish("Solo", 100, 10)])
    assert names(top) == names(bottom) == ["Solo"]


def test_food_cost_pct_is_null_when_it_does_not_fit_or_there_are_no_sales() -> None:
    top, _ = rank_dishes([dish("Caro", 1, 100_000), dish("Gratis", 0, 5), dish("Ok", 3, 1)])
    by = {i.name: i for i in top}
    assert by["Caro"].food_cost_pct is None  # 10,000,000 %
    assert by["Gratis"].food_cost_pct is None and by["Gratis"].margin == -5
    assert by["Ok"].food_cost_pct == Decimal("33.3333")
    assert by["Ok"].units == Decimal("1")


def test_a_recipe_that_took_no_cost_has_no_margin_and_never_leads() -> None:
    top, bottom = rank_dishes([dish("Vacia", 9000, 0), dish("Con", 100, 50)])
    assert names(top) == ["Con"]
    assert names(bottom) == ["Con", "Vacia"]
    assert (bottom[1].margin, bottom[1].food_cost_pct) == (None, None)


def test_equal_names_and_margins_fall_back_to_the_id() -> None:
    rows = [dish("Igual", 1000, 100) for _ in range(3)]
    top, bottom = rank_dishes(rows)
    ids = sorted(r.menu_item_id for r in rows)
    assert [i.menu_item_id for i in top] == [i.menu_item_id for i in bottom] == ids
