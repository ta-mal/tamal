"""One whole push: every document of a `PushRequest`, merged against what the server has."""

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from uuid import UUID

from pydantic import JsonValue

from tamal_contracts.common import Model
from tamal_contracts.pos import CashMovement, Order, PinSession, Shift
from tamal_contracts.sync import (
    PushEntity,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResult,
    check_document,
    document_id,
)
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.identity import proven_sessions
from tamal_pos_core.merge import (
    merge_cash_movement,
    merge_order,
    merge_pin_session,
    merge_shift,
)
from tamal_pos_core.merge_copies import sources_of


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
    merge_sources: Mapping[UUID, Order] = field(default_factory=dict)
    """The other stored orders of the location merged into an order the push names (their
    stored `merged_into_order_id`), by id (#481): their lines may back the copies a table merge
    made (`tamal_pos_core.merge_copies`). Empty: no copy is recognised, each is checked against
    the menu."""


@dataclass(frozen=True, slots=True)
class PushMerge:
    results: list[PushResult]
    """One per pushed document: the PIN sessions, the shifts, the orders, the cash movements."""

    orders: list[Order]
    """The orders to write: new or changed, in their merged form. Same for the next two."""

    shifts: list[Shift]
    cash_movements: list[CashMovement]
    pin_sessions: list[PinSession] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class CheckedPush:
    """Every document of a push, checked on its own and in push order: the typed document, or
    its `rejected` result (code `invalid`) when it does not pass the contract's models."""

    pin_sessions: list[PinSession | PushResult]
    shifts: list[Shift | PushResult]
    orders: list[Order | PushResult]
    cash_movements: list[CashMovement | PushResult]


def _each[T: Model](
    model: type[T], entity: PushEntity, raws: list[dict[str, JsonValue]]
) -> list[T | PushResult]:
    return [check_document(model, entity, raw) for raw in raws]


def check_push(request: PushRequest) -> CheckedPush:
    """Check each document of a push as if it had arrived on its own. One that fails never
    drops the others: a sale that passes the models is always merged."""
    return CheckedPush(
        pin_sessions=_each(PinSession, PushEntity.pin_session, request.pin_sessions),
        shifts=_each(Shift, PushEntity.shift, request.shifts),
        orders=_each(Order, PushEntity.order, request.orders),
        cash_movements=_each(CashMovement, PushEntity.cash_movement, request.cash_movements),
    )


def _named(entity: PushEntity, raws: list[dict[str, JsonValue]]) -> list[tuple[PushEntity, UUID]]:
    # PushRequest lets through only documents with a readable id.
    return [(entity, doc_id) for raw in raws if (doc_id := document_id(raw)) is not None]


def merge_push(request: PushRequest, stored: StoredDocuments, ctx: PushContext) -> PushMerge:
    """Merge every document of a push. Nothing is written: the caller stores what comes back.

    Each document is checked on its own first (`check_push`): one that does not pass the
    models comes back `rejected` with code `invalid`, in its place among the results, and the
    others are merged. PIN sessions go first: they are what stands behind the people the
    documents name. Then shifts, so a cash movement pushed together with its shift finds it.
    A shift that this same push closes does not make the push's own payments late:
    `shift_closed` looks at what was closed before the push arrived.
    """
    wrong: tuple[PushRejection, str] | None = None
    if request.location_id != ctx.location_id:
        wrong = (PushRejection.wrong_location, "the push names a location that is not the device's")
    elif request.device_id != ctx.device_id:
        wrong = (PushRejection.wrong_device, "the push names a device that is not the token's")
    if wrong is not None:
        documents = (
            _named(PushEntity.pin_session, request.pin_sessions)
            + _named(PushEntity.shift, request.shifts)
            + _named(PushEntity.order, request.orders)
            + _named(PushEntity.cash_movement, request.cash_movements)
        )
        rejected = [
            PushResult(
                entity=entity, id=id, outcome=PushOutcome.rejected, code=wrong[0], message=wrong[1]
            )
            for entity, id in documents
        ]
        return PushMerge(results=rejected, orders=[], shifts=[], cash_movements=[])

    checked = check_push(request)
    closed_before = {shift.id: shift for shift in stored.shifts.values() if shift.close is not None}
    ctx = replace(
        ctx,
        sent_at=request.sent_at,
        closed_shifts={**ctx.closed_shifts, **closed_before},
    )
    results: list[PushResult] = []
    sessions = dict(stored.pin_sessions)
    changed_sessions: dict[UUID, PinSession] = {}
    for session in checked.pin_sessions:
        if isinstance(session, PushResult):
            results.append(session)
            continue
        merged_session = merge_pin_session(sessions.get(session.id), session, ctx)
        results.append(merged_session.result)
        if merged_session.changed and merged_session.document is not None:
            sessions[session.id] = changed_sessions[session.id] = merged_session.document
    keys = None if ctx.proof_keys is UNCHECKED else ctx.proof_keys
    ctx = replace(ctx, pin_sessions=proven_sessions([*ctx.pin_sessions, *sessions.values()], keys))
    # A request that names an id twice merges the second copy into the result of the first.
    shifts, orders, cash = dict(stored.shifts), dict(stored.orders), dict(stored.cash_movements)
    changed_shifts: dict[UUID, Shift] = {}
    changed_orders: dict[UUID, Order] = {}
    changed_cash: dict[UUID, CashMovement] = {}

    for shift in checked.shifts:
        if isinstance(shift, PushResult):
            results.append(shift)
            continue
        merged_shift = merge_shift(shifts.get(shift.id), shift, ctx)
        results.append(merged_shift.result)
        if merged_shift.changed and merged_shift.document is not None:
            shifts[shift.id] = changed_shifts[shift.id] = merged_shift.document
    pushed = {o.id: o for o in checked.orders if not isinstance(o, PushResult)}
    held = {**stored.merge_sources, **stored.orders}.values()  # each id once
    for order in checked.orders:
        if isinstance(order, PushResult):
            results.append(order)
            continue
        merged_in = sources_of(order.id, held, pushed)  # #481: as held before this push
        merged_order = merge_order(orders.get(order.id), order, ctx, merged_in=merged_in)
        results.append(merged_order.result)
        if merged_order.changed and merged_order.document is not None:
            orders[order.id] = changed_orders[order.id] = merged_order.document
    for movement in checked.cash_movements:
        if isinstance(movement, PushResult):
            results.append(movement)
            continue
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
