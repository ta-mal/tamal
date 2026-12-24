"""The mock's alerts (TM-212): worked out on every read from its own storeroom, prices, counts and dish
costs, with the rules of `supabase/migrations/20261225090000_alerts.sql`. What was marked as seen is kept
with the storeroom, so it resets with it. One that ended is dropped, so `status=resolved` lists none."""

# ruff: noqa: E501

import datetime as dt
from decimal import ROUND_HALF_UP, Decimal
from itertools import pairwise
from threading import Lock
from typing import Any
from uuid import UUID, uuid4

from pydantic import JsonValue

from tamal_contracts import finance as f
from tamal_contracts.alerts import alert_text
from tamal_mock_api import demo
from tamal_mock_api.inventory import InventoryState
from tamal_mock_api.kit import find

D = Decimal
_ONE_AT_A_TIME = Lock()
type Problem = tuple[UUID | None, f.AlertSubjectKind, D, dict[str, JsonValue]]
"""Its location, what it is about, how bad it is (higher is worse) and its `data`."""


def _text(value: Decimal) -> str:
    return f"{value.normalize():f}"


def _risen(costs: list[Decimal | None]) -> tuple[int, Decimal] | None:
    """Where the rise that still lasts began, and the cost it is told against."""
    start, base = 0, None
    for n, (was, now) in enumerate(pairwise(costs)):
        if was and now and round(now / was, 4) >= D("1.2"):
            start, base = (start if base else n), was
        elif base and (now is None or round(now / base, 4) < D("1.2")):
            base = None
    return None if base is None else (start, base)


def _uses(state: InventoryState, dish: UUID, ingredient: UUID) -> bool:
    return dish != ingredient and state._contains(dish, ingredient)


def problems(
    state: InventoryState, dishes: list[f.DishCost]
) -> dict[tuple[f.AlertKind, UUID, str], Problem]:
    """What is wrong now, by kind, subject and, for a price, when its rise began."""
    found: dict[tuple[f.AlertKind, UUID, str], Problem] = {}
    ingredient = f.AlertSubjectKind.ingredient
    for s in state.stock():
        if (
            s.min_qty is not None
            and s.on_hand < s.min_qty
            and not state.ingredients[s.ingredient_id].is_prepared
        ):
            found[f.AlertKind.low_stock, s.ingredient_id, ""] = (demo.LOC, ingredient, D(s.on_hand <= 0), {
                "name": s.name, "base_unit": s.base_unit, "on_hand": _text(s.on_hand), "min_qty": _text(s.min_qty),
                "suggested_qty": _text((s.max_qty or s.min_qty) - s.on_hand)})  # fmt: skip
    for id, history in state.prices.items():
        row = state.ingredients.get(id)
        rise = _risen([history[0].before, *(p.after for p in history)]) if history else None
        if row is None or rise is None or row.current_cost is None:
            continue
        now, was = row.current_cost, rise[1]
        used: list[dict[str, JsonValue]] = [{"menu_item_id": str(d.menu_item_id), "name": d.name}
                for d in sorted(dishes, key=lambda d: d.name) if _uses(state, d.menu_item_id, id)]  # fmt: skip
        worth = (now * (1 if row.base_unit == "pza" else 1000)).quantize(D("0.01"), ROUND_HALF_UP)
        found[f.AlertKind.price_increase, id, str(history[rise[0]].purchase_id)] = (None, ingredient, worth, {
            "name": row.name, "base_unit": row.base_unit, "since": demo.TODAY.isoformat(), "old_unit_price": _text(was),
            "new_unit_price": _text(now), "change_pct": _text(round((now / was - 1) * 100, 2)),
            "affected_menu_item_ids": [d["menu_item_id"] for d in used], "dishes": list[JsonValue](used)})  # fmt: skip
    closed = [c for c in state.counts.values() if c.closed_at is not None]
    if closed:
        last = max(closed, key=lambda c: c.closed_at or dt.datetime.min)
        told = state.variance(last.id)
        gone = [x for x in told.lines if x.over_tolerance and (x.difference_value or 0) < 0
                and x.difference_qty <= (D("-0.05") if x.base_unit == "pza" else D("-0.5"))]  # fmt: skip
        gone.sort(key=lambda x: (x.difference_value or 0, x.name))
        if gone:
            found[f.AlertKind.inventory_variance, last.id, ""] = (last.location_id, f.AlertSubjectKind.stock_count, D(0), {
                "count_id": str(last.id), "closed_at": told.closed_at.isoformat(), "difference_value": told.difference_value,
                "over_tolerance_value": told.over_tolerance_value, "missing_value": -sum(x.difference_value or 0 for x in gone),
                "missing": [{"ingredient_id": str(x.ingredient_id), "name": x.name, "value": -(x.difference_value or 0)} for x in gone]})  # fmt: skip
    for d in dishes:
        if d.over_target and d.food_cost_pct is not None:
            found[f.AlertKind.margin_breach, d.menu_item_id, ""] = (
                demo.LOC, f.AlertSubjectKind.menu_item, -(100 - d.food_cost_pct).quantize(D("0.1"), ROUND_HALF_UP), {
                "name": d.name, "food_cost_pct": _text(d.food_cost_pct),
                "target_food_cost_pct": _text(d.target_food_cost_pct), "suggested_price": d.suggested_price})  # fmt: skip
    return found


def refresh(state: InventoryState, dishes: list[f.DishCost]) -> list[f.Alert]:
    """One row per problem: updated while it lasts, dropped when it ends, open again if it is worse."""
    with _ONE_AT_A_TIME:
        now, wrong = dt.datetime.now(dt.UTC), problems(state, dishes)
        state.alerts = {key: a for key, a in state.alerts.items() if key in wrong}
        for key, (location, subject, value, data) in wrong.items():
            title, body = alert_text(key[0], data)
            told: dict[str, Any] = {
                "data": data,
                "title_es": title,
                "body_es": body,
                "last_seen_at": now,
            }
            old = state.alerts.get(key)
            if old is None:
                old = f.Alert(id=uuid4(), location_id=location, kind=key[0], severity=f.AlertSeverity.warning,
                              status=f.AlertStatus.open, subject_kind=subject, subject_id=key[1], first_seen_at=now, **told)  # fmt: skip
            state.alerts[key] = old.model_copy(update=told)
            state.worth[old.id] = value
            if value > state.seen_worth.get(old.id, value):
                mark(state, old.id, False)
        return list(state.alerts.values())


def mark(state: InventoryState, id: UUID, seen: bool) -> f.Alert:
    alert = find(list(state.alerts.values()), id, "alert")
    want = f.AlertStatus.acknowledged if seen else f.AlertStatus.open
    if alert.status is want:
        return alert
    if seen:
        state.seen_worth[id] = state.worth[id]
    else:
        state.seen_worth.pop(id, None)
    key = next(k for k, a in state.alerts.items() if a.id == id)
    state.alerts[key] = alert.model_copy(update={
        "status": want, "acknowledged_by": demo.MARISOL if seen else None,
        "acknowledged_at": dt.datetime.now(dt.UTC) if seen else None})  # fmt: skip
    return state.alerts[key]
