"""The mock's money lost (TM-210): its own counts, waste and purchases, added up as the real API does
(`tamal_contracts.losses`)."""

# ruff: noqa: E501

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal
from uuid import UUID

from mermia_fixtures import tamal as t
from tamal_contracts import finance as f
from tamal_contracts import inventory as inv
from tamal_contracts import purchasing as pu
from tamal_contracts.losses import Bought, Counted, Wasted, losses
from tamal_mock_api import demo
from tamal_mock_api.inventory import InventoryState


def _day(at: dt.datetime) -> dt.date:
    local, cutoff = at.astimezone(demo.TZ), t.BUSINESS_DAY_CUTOFF
    return (local - dt.timedelta(hours=cutoff.hour, minutes=cutoff.minute)).date()


def _counted(state: InventoryState) -> Iterator[Counted]:
    for count in state.counts.values():
        told = state.variance(count.id)
        for x in told.lines:
            yield Counted(count.location_id, count.id, told.closed_at, x.ingredient_id, x.name, x.base_unit,
                          x.difference_qty, x.difference_value, x.over_tolerance)  # fmt: skip


def _wasted(state: InventoryState, start: dt.date, end: dt.date) -> Iterator[Wasted]:
    for m in state.movements:  # one by entry and ingredient; an undone one is not there
        if m.kind is inv.MovementKind.waste and start <= m.business_date <= end:
            row = state.ingredients[m.ingredient_id]
            yield Wasted(m.location_id, row.id, row.name, row.base_unit, m.occurred_at, -m.qty_delta,
                         -(m.value or 0))  # fmt: skip


def _bought(state: InventoryState) -> Iterator[Bought]:
    for id, history in state.prices.items():
        row = state.ingredients[id]
        for price in history:  # what a person typed has no purchase, and a cancelled one no price
            made = state.purchases.get(price.purchase_id)
            if (
                made is None
                or made.status is not pu.PurchaseStatus.confirmed
                or made.confirmed_at is None
                or price.before is None
                or price.after is None
            ):
                continue
            paid = [x for x in made.lines if x.ingredient_id == id and x.line_total > 0]
            qty = sum((x.qty_base or Decimal(0) for x in paid), Decimal(0))
            if qty > 0:
                day = min(made.document_date, _day(made.confirmed_at))
                yield Bought(made.location_id, made.id, day, made.confirmed_at, id, row.name, row.base_unit,
                             qty, sum(x.line_total for x in paid), price.before, price.after)  # fmt: skip


def report(
    state: InventoryState, start: dt.date, end: dt.date, location_id: UUID | None
) -> f.LossReport:
    return losses(
        location_id,
        start,
        end,
        [demo.LOC],
        [c for c in _counted(state) if start <= _day(c.closed_at) <= end],
        list(_wasted(state, start, end)),
        [b for b in _bought(state) if start <= b.document_date <= end],
    )
