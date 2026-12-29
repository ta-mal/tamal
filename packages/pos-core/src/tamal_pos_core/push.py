"""One whole push: every document of a `PushRequest`, merged against what the server has."""

import datetime as dt
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from functools import partial
from uuid import UUID

from pydantic import JsonValue

from tamal_contracts.common import Model
from tamal_contracts.pos import CashMovement, CashMovementKind, Order, PinSession, Shift, SyncFlag
from tamal_contracts.sync import (
    PushEntity,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResult,
    check_document,
    document_id,
)
from tamal_pos_core.calendar import in_calendar
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.copy_of import fold_sources_named
from tamal_pos_core.flags import in_contract_order
from tamal_pos_core.identity import proven_sessions
from tamal_pos_core.merge import (
    Merged,
    merge_cash_movement,
    merge_order,
    merge_pin_session,
    merge_shift,
)
from tamal_pos_core.merge_copies import sources_of
from tamal_pos_core.merge_voids import MergeSight
from tamal_pos_core.table_cash import covered_payments_of, is_cross_receipt, left_received_of


@dataclass(frozen=True, slots=True)
class StoredDocuments:
    """What the server holds for the ids a push names. An id that is missing is new.

    `shifts` should also hold the shifts that the pushed payments and cash movements point at:
    that is how `shift_closed` and a cash movement of another location are noticed.
    """

    orders: Mapping[UUID, Order] = field(default_factory=dict)
    refused_orders: frozenset[UUID] = frozenset()
    """Pushed order ids the caller will refuse whatever the merge says (another location's, a
    stored document it cannot read, or since #655 one the database refused when the caller
    first wrote this push): their lines are no merge's copies (#626)."""
    shifts: Mapping[UUID, Shift] = field(default_factory=dict)
    cash_movements: Mapping[UUID, CashMovement] = field(default_factory=dict)
    payments_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1334: when the server first stored each payment of `orders` (its own clock)."""
    reversals_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1334: when it stored the reversal each of them holds, by payment id (a replacing
    reversal is a new receipt, #1560)."""
    voids_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1539 items 4 and 7: when the server stored the void each held line holds, by line id, of
    `orders` and `fold_sources` (`PushContext.voids_received`)."""
    events_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1539 items 4 and 7: the same for each held order event, by event id."""
    sends_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#2049: when the server first stored each held line of `orders` as sent, by line id
    (`PushContext.sends_received`)."""
    pin_sessions: Mapping[UUID, PinSession] = field(default_factory=dict)
    """The PIN sessions of the pushing device: the ones the push names, and the ones that can
    stand behind what it brings (those that started within `pin_session_max` before the
    earliest instant in the push)."""
    fold_sources: Mapping[UUID, Order] = field(default_factory=dict)
    """#1444 review: stored orders of the location that the `merged_in` events of `orders` name
    and the push does not: what ties a void a join carried to a fold the server held. The API
    reads only those `carried_voids.fold_sources_needed` names (at most `MAX_FOLD_SOURCES`).
    One also in `orders` may be left out here."""


@dataclass(frozen=True, slots=True)
class PushMerge:
    results: list[PushResult]
    """One per pushed document: the PIN sessions, the shifts, the orders, the cash movements."""

    orders: list[Order]
    """The orders to write: new or changed, in their merged form. Same for the next two."""

    shifts: list[Shift]
    cash_movements: list[CashMovement]
    pin_sessions: list[PinSession] = field(default_factory=list)
    backed_by: dict[UUID, frozenset[UUID]] = field(default_factory=dict)
    """#481: an order to write whose table-merge copies are off the menu but not held
    `price_changed`, because the orders named here, merged into it by this push, held the same
    lines. The caller stores those orders first; if it cannot store one, it adds
    `price_changed` to this order before storing it (in the document and its result)."""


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


def _inside_the_calendar[T: Model](
    entity: PushEntity, documents: list[T | PushResult], skewed: set[tuple[PushEntity, UUID]]
) -> list[T | PushResult]:
    held: list[T | PushResult] = []
    for item in documents:
        if isinstance(item, PushResult):
            held.append(item)
            continue
        clamped, far = in_calendar(item)
        if far:
            skewed.add((entity, clamped.id))  # type: ignore[attr-defined]
        held.append(clamped)
    return held


def _skewed[T: Model](
    entity: PushEntity, merged: Merged[T], skewed: set[tuple[PushEntity, UUID]]
) -> Merged[T]:
    """#1009: a document with an instant at or past the calendar's edge is stored (at the edge)
    and flagged `clock_skew`, whatever the merge made of the rest."""
    doc = merged.document
    if doc is None or (entity, doc.id) not in skewed:  # type: ignore[attr-defined]
        return merged
    if entity is PushEntity.pin_session and merged.result.outcome is PushOutcome.unchanged:
        # #1026: the first copy of a session is the one kept and never changes; a far-off copy
        # pushed again is not a new fact, so the stored row gets no mark.
        return merged
    flags = getattr(doc, "flags", [])
    had = SyncFlag.clock_skew in flags
    outcome = merged.result.outcome
    if not had and outcome is PushOutcome.unchanged:
        outcome = PushOutcome.merged
    result = merged.result.model_copy(
        update={
            "outcome": outcome,
            "flags": in_contract_order({*merged.result.flags, SyncFlag.clock_skew}),
        }
    )
    doc = doc.model_copy(update={"flags": in_contract_order({*flags, SyncFlag.clock_skew})})
    return replace(merged, document=doc, result=result)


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
    # A `qr` payment, a `qr_checkout_*` event or a reversal of a `qr` payment new to the server
    # is flagged `permission_missing` here: only `server_facts.merge_server_facts` makes them
    # (#879, contract section 5.10).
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
    # #1016: the PIN sessions as the device signed them, before a far-off time is held at the edge
    signed: dict[UUID, PinSession] = {}
    for sent in checked.pin_sessions:  # an id named twice: the first copy is the one kept
        if isinstance(sent, PinSession) and sent.device_id == ctx.device_id:
            signed.setdefault(sent.id, sent)
    # #1023: the orders and cash movements as sent, for the managers' proofs on them
    sent_orders: dict[UUID, Order] = {}
    for sent_order in checked.orders:
        if isinstance(sent_order, Order):
            sent_orders.setdefault(sent_order.id, sent_order)
    sent_cash: dict[UUID, CashMovement] = {}
    for sent_movement in checked.cash_movements:
        if isinstance(sent_movement, CashMovement):
            sent_cash.setdefault(sent_movement.id, sent_movement)
    # #1009: documents with an instant at or past the calendar's edge
    skewed: set[tuple[PushEntity, UUID]] = set()
    checked = CheckedPush(
        pin_sessions=_inside_the_calendar(PushEntity.pin_session, checked.pin_sessions, skewed),
        shifts=_inside_the_calendar(PushEntity.shift, checked.shifts, skewed),
        orders=_inside_the_calendar(PushEntity.order, checked.orders, skewed),
        cash_movements=_inside_the_calendar(
            PushEntity.cash_movement, checked.cash_movements, skewed
        ),
    )
    closed_before = {shift.id: shift for shift in stored.shifts.values() if shift.close is not None}
    ctx = replace(
        ctx,
        sent_at=request.sent_at,
        payments_received=stored.payments_received,
        reversals_received=stored.reversals_received,
        # #1539 items 4 and 7: the server's receipts of held voids and events, for the carries
        voids_received={**ctx.voids_received, **stored.voids_received},
        events_received={**ctx.events_received, **stored.events_received},
        sends_received={**ctx.sends_received, **stored.sends_received},  # #2049
        closed_shifts={**ctx.closed_shifts, **closed_before},
        # #1521: the stored receipts of another shift's cash and corrections it is given too
        cross_receipts={
            **{
                m.id: m
                for m in stored.cash_movements.values()
                if is_cross_receipt(m) or m.kind is CashMovementKind.correction
            },
            **ctx.cross_receipts,
        },
    )
    results: list[PushResult] = []
    sessions = dict(stored.pin_sessions)
    changed_sessions: dict[UUID, PinSession] = {}
    for session in checked.pin_sessions:
        if isinstance(session, PushResult):
            results.append(session)
            continue
        merged_session = _skewed(
            PushEntity.pin_session,
            merge_pin_session(
                sessions.get(session.id), session, ctx, signed=signed.get(session.id)
            ),
            skewed,
        )
        results.append(merged_session.result)
        if merged_session.changed and merged_session.document is not None:
            sessions[session.id] = changed_sessions[session.id] = merged_session.document
    keys = None if ctx.proof_keys is UNCHECKED else ctx.proof_keys
    # Only a session this push stored is proven by the time as sent; a stored one never was.
    # A later push's work behind a far-off session is held, never refused (#1023): a manager
    # clears the hold.
    # TODO: #1026 keep the sent time to prove it again, if far-off clocks are common.
    proofs = {id: signed[id] for id in changed_sessions if id in signed}
    ctx = replace(
        ctx, pin_sessions=proven_sessions([*ctx.pin_sessions, *sessions.values()], keys, proofs)
    )
    # A request that names an id twice merges the second copy into the result of the first.
    shifts, orders, cash = dict(stored.shifts), dict(stored.orders), dict(stored.cash_movements)
    changed_shifts: dict[UUID, Shift] = {}
    changed_orders: dict[UUID, Order] = {}
    changed_cash: dict[UUID, CashMovement] = {}

    for shift in checked.shifts:
        if isinstance(shift, PushResult):
            results.append(shift)
            continue
        merged_shift = _skewed(
            PushEntity.shift, merge_shift(shifts.get(shift.id), shift, ctx), skewed
        )
        results.append(merged_shift.result)
        if merged_shift.changed and merged_shift.document is not None:
            shifts[shift.id] = changed_shifts[shift.id] = merged_shift.document
    if ctx.refund_shifts is not None:
        # #1689: a refund may name a shift stored, or one this push brings (an offline tablet
        # pushes its shift and its refunds together)
        here = {k for k, s in shifts.items() if s.location_id == ctx.location_id}
        ctx = replace(ctx, refund_shifts=frozenset(ctx.refund_shifts) | here)
    in_sight = _in_sight(checked.orders, stored, ctx)
    merging = _merging(checked.orders, stored.orders, ctx, in_sight)
    backed_by: dict[UUID, frozenset[UUID]] = {}
    for order in checked.orders:
        if isinstance(order, PushResult):
            results.append(order)
            continue
        # #481: the orders this push merges into this one, as held before this push
        merged_in = sources_of(order.id, stored.orders.values(), merging)
        merged_order = _skewed(
            PushEntity.order,
            merge_order(
                orders.get(order.id),
                order,
                ctx,
                merged_in=merged_in,
                sight=in_sight,
                # #1026: only the first copy of an id has its sent form; a later copy is held
                # (never refused), so it cannot borrow the first copy's proof times.
                signed=sent_orders.pop(order.id, None),
            ),
            skewed,
        )
        results.append(merged_order.result)
        if merged_order.changed and merged_order.document is not None:
            orders[order.id] = changed_orders[order.id] = merged_order.document
            if merged_order.backed_by:  # an id named twice: what either copy relied on
                backed_by[order.id] = backed_by.get(order.id, frozenset()) | merged_order.backed_by
    # #1496: what a receipt's closed shift left, that shift closed in this push too
    ctx = replace(ctx, left_closes={k: s for k, s in shifts.items() if s.close is not None})
    # #1591: whose tip each payment a payout names is, read from this push's orders too
    pushed_pays = {pay.id: o for o in changed_orders.values() for pay in o.payments}
    if pushed_pays:
        ctx = replace(ctx, tip_orders={**ctx.tip_orders, **pushed_pays})
    for movement in checked.cash_movements:
        if isinstance(movement, PushResult):
            results.append(movement)
            continue
        # #1524: the movement a correction points at, as held (with its flags): one sent later in
        # this push is not read, nor one the server refuses (security review), so a correction
        # sent ahead of its receipt, or of a refused one, is a manager's (`flags_of_cash_movement`)
        aim = movement.corrects_id
        target = None if aim is None else _held_cash(aim, cash, ctx)
        merged_cash = _skewed(
            PushEntity.cash_movement,
            merge_cash_movement(
                cash.get(movement.id),
                movement,
                ctx,
                shifts.get(movement.shift_id),
                signed=sent_cash.pop(movement.id, None),  # #1026: first copy only, as orders
                target=target,
                # #1760: and the rest of its chain, read the same way
                held=partial(_held_cash, cash=cash, ctx=ctx),
            ),
            skewed,
        )
        results.append(merged_cash.result)
        if merged_cash.changed and merged_cash.document is not None:
            cash[movement.id] = changed_cash[movement.id] = merged_cash.document
            # #1496: a later receipt of the same closed shift's cash in this push counts it too,
            # and so does a correction of a receipt this push brought (a correction of one the
            # server already held is not read here: the receipt after it may be flagged)
            fixed = cash.get(movement.corrects_id) if movement.corrects_id is not None else None
            # #1502: as merged, with the flags the server gave it: a held write-off counts nothing
            merged = merged_cash.document
            moved = [merged] if fixed is None else [fixed, merged]
            for pair, amount in left_received_of(moved).items():
                held = ctx.left_received.get(pair, 0)
                change = amount if fixed is None else amount - fixed.amount
                ctx = replace(ctx, left_received={**ctx.left_received, pair: max(0, held + change)})
            # #1511: a later receipt in this push of a payment this one covers is flagged too;
            # #1524: not after one held as not a cashier's (`covered_payments_of`)
            covered = covered_payments_of([merged])
            if covered:
                ctx = replace(ctx, covered_payments={**covered, **ctx.covered_payments})
            # #1591: and a later payout in this push of a tip this one pays
            if merged.kind is CashMovementKind.tip_payout and merged.id not in ctx.refused_cash:
                ctx = replace(ctx, tip_payouts={**ctx.tip_payouts, merged.id: merged})
            # #1521: what a close left is read with another drawer's receipt of its cash, or a
            # correction of one, merged earlier in this push (as merged, with its flags); never
            # one the server refuses before writing (security review of #1524)
            crossing = is_cross_receipt(merged) or merged.kind is CashMovementKind.correction
            if crossing and merged.id not in ctx.refused_cash:
                aimed = {} if target is None else {target.id: target}
                ctx = replace(
                    ctx, cross_receipts={**aimed, **ctx.cross_receipts, merged.id: merged}
                )

    return PushMerge(
        results=results,
        orders=list(changed_orders.values()),
        shifts=list(changed_shifts.values()),
        cash_movements=list(changed_cash.values()),
        pin_sessions=list(changed_sessions.values()),
        backed_by=backed_by,
    )


def _held_cash(
    aim: UUID, cash: Mapping[UUID, CashMovement], ctx: PushContext
) -> CashMovement | None:
    """A movement the server holds for a correction to point at: stored, or merged earlier in
    this push (`cash`), or one the caller loaded as a correction's target (`ctx.corrected`);
    never one the server refuses."""
    return None if aim in ctx.refused_cash else cash.get(aim) or ctx.corrected.get(aim)


def _in_sight(
    pushed: list[Order | PushResult], stored: StoredDocuments, ctx: PushContext
) -> MergeSight:
    """#626: the orders this push brings, as the server would hold them after it, and what it
    held for them before: where a table merge's copies are looked for (`merge_voids`). A pushed
    order the merge rejects (another location, amounts beyond the contract) or the caller
    refuses (`refused_orders`) is out of sight."""
    after: dict[UUID, Order] = {}
    for order in pushed:
        if isinstance(order, PushResult) or order.id in stored.refused_orders:
            continue
        if order.id in after:  # named twice: the second copy merges into the first
            merged = merge_order(after[order.id], order, ctx)
        else:
            merged = merge_order(stored.orders.get(order.id), order, ctx)
        if merged.document is not None:
            after[order.id] = merged.document
    before = {id: stored.orders[id] for id in after if id in stored.orders}
    bills = {**stored.fold_sources, **stored.orders}
    named = fold_sources_named(before.values())
    return MergeSight(
        orders=after, held=before, sources={id: bills[id] for id in named if id in bills}
    )


def _merging(
    pushed: list[Order | PushResult],
    stored: Mapping[UUID, Order],
    ctx: PushContext,
    sight: MergeSight,
) -> dict[UUID, Order]:
    """#481: the orders the server held unmerged that this push sends merged into another, as
    the server will hold them after this push, by id. One the merge rejects (another location,
    amounts beyond the contract) is left out. Merged ahead of the push's own loop, which merges
    them again the same way: what backs a copy does not depend on where the push names it."""
    ids = {
        order.id
        for order in pushed
        if not isinstance(order, PushResult)
        and order.merged_into_order_id is not None
        and order.id in stored
        and stored[order.id].merged_into_order_id is None
    }
    held = {id: stored[id] for id in ids}
    changed: dict[UUID, Order] = {}
    for order in pushed:
        if isinstance(order, PushResult) or order.id not in ids:
            continue
        merged = merge_order(held[order.id], order, ctx, sight=sight)
        if merged.changed and merged.document is not None:
            held[order.id] = changed[order.id] = merged.document
    return changed
