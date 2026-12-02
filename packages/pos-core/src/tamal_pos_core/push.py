"""One whole push: every document of a `PushRequest`, merged against what the server has."""

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from uuid import UUID

from tamal_contracts.pos import CashMovement, Order, PinSession, Shift
from tamal_contracts.sync import PushEntity, PushOutcome, PushRejection, PushRequest, PushResult
from tamal_pos_core.context import PushContext
from tamal_pos_core.identity import proven_sessions
from tamal_pos_core.merge import (
    merge_cash_movement,
    merge_order,
    merge_pin_session,
    merge_shift,
)


@dataclass(frozen=True, slots=True)
class StoredDocuments:
    """What the server holds for the ids a push names. An id that is missing is new.

    `shifts` should also hold the shifts that the pushed payments and cash movements point at:
    that is how `shift_closed` and a cash movement of another location are noticed.
    """

    orders: Mapping[UUID, Order] = field(default_factory=dict)
    shifts: Mapping[UUID, Shift] = field(default_factory=dict)
    cash_movements: Mapping[UUID, CashMovement] = field(default_factory=dict)
    pin_sessions: Mapping[UUID, PinSession] = field(default_factory=dict)
    """The PIN sessions of the pushing device: the ones the push names, and the ones that can
    stand behind what it brings (those that started within `pin_session_max` before the
    earliest instant in the push)."""


@dataclass(frozen=True, slots=True)
class PushMerge:
    results: list[PushResult]
    """One per pushed document: the PIN sessions, the shifts, the orders, the cash movements."""

    orders: list[Order]
    """The orders to write: new or changed, in their merged form. Same for the next two."""

    shifts: list[Shift]
    cash_movements: list[CashMovement]
    pin_sessions: list[PinSession] = field(default_factory=list)


def merge_push(request: PushRequest, stored: StoredDocuments, ctx: PushContext) -> PushMerge:
    """Merge every document of a push. Nothing is written: the caller stores what comes back.

    PIN sessions go first: they are what stands behind the people the documents name. Then
    shifts, so a cash movement pushed together with its shift finds it. A shift that this
    same push closes does not make the push's own payments late: `shift_closed` looks at what
    was closed before the push arrived.
    """
    wrong: tuple[PushRejection, str] | None = None
    if request.location_id != ctx.location_id:
        wrong = (PushRejection.wrong_location, "the push names a location that is not the device's")
    elif ctx.device_id is not None and request.device_id != ctx.device_id:
        wrong = (PushRejection.wrong_device, "the push names a device that is not the token's")
    if wrong is not None:
        documents = (
            [(PushEntity.pin_session, session.id) for session in request.pin_sessions]
            + [(PushEntity.shift, shift.id) for shift in request.shifts]
            + [(PushEntity.order, order.id) for order in request.orders]
            + [(PushEntity.cash_movement, movement.id) for movement in request.cash_movements]
        )
        rejected = [
            PushResult(
                entity=entity, id=id, outcome=PushOutcome.rejected, code=wrong[0], message=wrong[1]
            )
            for entity, id in documents
        ]
        return PushMerge(results=rejected, orders=[], shifts=[], cash_movements=[])

    closed_before = {shift.id: shift for shift in stored.shifts.values() if shift.close is not None}
    ctx = replace(
        ctx,
        sent_at=request.sent_at,
        device_id=ctx.device_id or request.device_id,
        closed_shifts={**ctx.closed_shifts, **closed_before},
    )
    results: list[PushResult] = []
    sessions = dict(stored.pin_sessions)
    changed_sessions: dict[UUID, PinSession] = {}
    for session in request.pin_sessions:
        merged_session = merge_pin_session(sessions.get(session.id), session, ctx)
        results.append(merged_session.result)
        if merged_session.changed and merged_session.document is not None:
            sessions[session.id] = changed_sessions[session.id] = merged_session.document
    ctx = replace(ctx, pin_sessions=[*ctx.pin_sessions, *proven_sessions(sessions.values())])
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
        pin_sessions=list(changed_sessions.values()),
    )
