"""The storeroom's money is costing data (#564, contract v0.27.0; the database since TM-562).

A caller without `costing.read` (cashier, waiter, kitchen) still reads stock on hand, counts,
waste and production, but every cost in them is null, and a production batch's `consumed`
(rows of the stock ledger, which add up to the sub-recipe) is `[]`. The real routes get the
same from the database: the costs live in `costing.read` tables, read with a left join.
"""

from typing import Annotated

from fastapi import Depends

from tamal_contracts import inventory as inv
from tamal_contracts.permissions import Permission
from tamal_mock_api.kit import UserAuth
from tamal_mock_api.routes_core import me_of


def sees_costs(auth: UserAuth) -> bool:
    return Permission.costing_read in me_of(auth.credentials if auth else "").permissions


SeesCosts = Annotated[bool, Depends(sees_costs)]


def ingredient(row: inv.Ingredient, auth: UserAuth) -> inv.Ingredient:
    """For the CRUD factory, which hands over the caller's token."""
    return row if sees_costs(auth) else row.model_copy(update={"current_cost": None})


def stock_item(row: inv.StockItem, costs: bool) -> inv.StockItem:
    return row if costs else row.model_copy(update={"unit_cost": None, "value": None})


def waste_entry(row: inv.WasteEntry, costs: bool) -> inv.WasteEntry:
    return row if costs else row.model_copy(update={"value": None})


def production_batch(row: inv.ProductionBatch, costs: bool) -> inv.ProductionBatch:
    return row if costs else row.model_copy(update={"unit_cost": None, "consumed": []})


def count_summary(row: inv.CountSummary, costs: bool) -> inv.CountSummary:
    return row if costs else row.model_copy(update={"difference_value": None})
