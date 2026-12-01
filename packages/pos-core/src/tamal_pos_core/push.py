"""One whole push: every document of a `PushRequest`, merged against what the server has."""

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from uuid import UUID

from tamal_contracts.pos import CashMovement, Order, Shift
from tamal_contracts.sync import PushEntity, PushOutcome, PushRequest, PushResult
from tamal_pos_core.context import PushContext
from tamal_pos_core.merge import merge_cash_movement, merge_order, merge_shift


@dataclass(frozen=True, slots=True)
class StoredDocuments:
    """What the server holds for the ids a push names. An id that is missing is new.

    `shifts` should also hold the shifts that the pushed payments and cash movements point at:
    that is how `shift_closed` and a cash movement of another location are noticed.
    """

    orders: Mapping[UUID, Order] = field(default_factory=dict)
    shifts: Mapping[UUID, Shift] = field(default_factory=dict)
    cash_movements: Mapping[UUID, CashMovement] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class PushMerge:
    results: list[PushResult]
    """One per pushed document: the shifts, then the orders, then the cash movements."""

    orders: list[Order]
    """The orders to write: new or changed, in their merged form. Same for the next two."""

    shifts: list[Shift]
    cash_movements: list[CashMovement]


def merge_push(request: PushRequest, stored: StoredDocuments, ctx: PushContext) -> PushMerge:
    """Merge every document of a push. Nothing is written: the caller stores what comes back.

    Shifts go first, so a cash movement pushed together with its shift finds it. A shift that
    this same push closes does not make the push's own payments late: `shift_closed` looks at
    what was closed before the push arrived.
    """
    if request.location_id != ctx.location_id:
        message = "the push names a location that is not the device's"
        documents = (
            [(PushEntity.shift, shift.id) for shift in request.shifts]
            + [(PushEntity.order, order.id) for order in request.orders]
            + [(PushEntity.cash_movement, movement.id) for movement in request.cash_movements]
        )
        rejected = [
            PushResult(entity=entity, id=id, outcome=PushOutcome.rejected, message=message)
            for entity, id in documents
        ]
        return PushMerge(results=rejected, orders=[], shifts=[], cash_movements=[])

    closed_before = {shift.id for shift in stored.shifts.values() if shift.close is not None}
    ctx = replace(
        ctx,
        sent_at=request.sent_at,
        closed_shift_ids=frozenset(ctx.closed_shift_ids) | closed_before,
    )
    results: list[PushResult] = []
    # A request that names an id twice merges the second copy into the result of the first.
    shifts, orders, cash = dict(stored.shifts), dict(stored.orders), dict(stored.cash_movements)
    changed_shifts: dict[UUID, Shift] = {}
    changed_orders: dict[UUID, Order] = {}
    changed_cash: dict[UUID, CashMovement] = {}

    for shift in request.shifts:
        merged_shift = merge_shift(shifts.get(shift.id), shift, ctx)
        results.append(merged_shift.result)
        if merged_shift.changed and merged_shift.document is not None:
            shifts[shift.id] = changed_shifts[shift.id] = merged_shift.document
    for order in request.orders:
        merged_order = merge_order(orders.get(order.id), order, ctx)
        results.append(merged_order.result)
        if merged_order.changed and merged_order.document is not None:
            orders[order.id] = changed_orders[order.id] = merged_order.document
    for movement in request.cash_movements:
        merged_cash = merge_cash_movement(
            cash.get(movement.id), movement, ctx, shifts.get(movement.shift_id)
        )
        results.append(merged_cash.result)
        if merged_cash.changed and merged_cash.document is not None:
            cash[movement.id] = changed_cash[movement.id] = merged_cash.document

    return PushMerge(
        results=results,
        orders=list(changed_orders.values()),
        shifts=list(changed_shifts.values()),
        cash_movements=list(changed_cash.values()),
    )
