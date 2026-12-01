"""How the server merges one pushed document into the one it has.

The rules are docs/tamal/03-api-contract.md section 5. A document a device sends means "this
is what I know", never "this is all there is": something missing from a push is unknown to
that device, not deleted. So:

- Lines, payments and events are a union by id and are never removed.
- What a line or a payment is stays as the server first saw it.
- `sent_at`, a void, a reversal, a shift's close are set once: the first one wins.
- The table, the waiter, the discounts, the split and the checks come from the last writer:
  the document with the later `updated_at`. On an exact tie the server keeps what it has.
- The status only moves forward, unless the order was reopened more times.
- Amounts are computed again with the money rules after merging.

Nothing here touches a database or the network: every function takes the stored document (or
None) and the pushed one, and returns what to store and what to answer.
"""

import datetime as dt
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from itertools import pairwise
from typing import Protocol
from uuid import UUID

from tamal_contracts.money import compute_order
from tamal_contracts.pos import (
    CashMovement,
    Check,
    EqualPart,
    Order,
    OrderEvent,
    OrderEventKind,
    OrderLine,
    OrderStatus,
    Payment,
    Shift,
    ShiftStatus,
    SplitMode,
    SyncFlag,
)
from tamal_contracts.sync import PushEntity, PushOutcome, PushResult
from tamal_pos_core.context import PushContext
from tamal_pos_core.flags import (
    changes_money_facts,
    clock_is_off,
    content_flags_of_order,
    content_flags_of_shift,
    flags_of_cash_movement,
    in_contract_order,
    paid_into_closed_shift,
)


@dataclass(frozen=True, slots=True)
class Merged[T]:
    """The answer for one pushed document."""

    document: T | None
    """What the server holds for this id after the push; None when the push was rejected.
    When `changed` is False there is nothing to write."""

    result: PushResult

    @property
    def changed(self) -> bool:
        return self.result.outcome in (PushOutcome.applied, PushOutcome.merged)


_OTHER_LOCATION = "the document belongs to another location"


class _HasId(Protocol):
    @property
    def id(self) -> UUID: ...


# Orders ---------------------------------------------------------------------------------------

# "Open, then closed or cancelled." When one device closed (it was paid) and another cancelled
# the same order, the sale wins.
_STATUS_RANK = {OrderStatus.open: 0, OrderStatus.cancelled: 1, OrderStatus.closed: 2}


def _first_by_id[T: _HasId](items: Iterable[T]) -> dict[UUID, T]:
    found: dict[UUID, T] = {}
    for item in items:
        found.setdefault(item.id, item)
    return found


def _union[T: _HasId](old: Sequence[T], new: Sequence[T], both: Callable[[T, T], T]) -> list[T]:
    """Everything either side has, once. `both` merges an item the two sides share."""
    mine, theirs = _first_by_id(old), _first_by_id(new)
    merged = [both(item, theirs[key]) if key in theirs else item for key, item in mine.items()]
    merged += [item for key, item in theirs.items() if key not in mine]
    return merged


def _keep_first[T](old: T, new: T) -> T:
    return old


def _merge_payment(old: Payment, new: Payment) -> Payment:
    if old.reversal is not None or new.reversal is None:
        return old
    return old.model_copy(update={"reversal": new.reversal})


def _merge_checks(last: Order, other: Order, payments: Sequence[Payment]) -> list[Check]:
    """The last writer's checks, plus any check that holds a payment: money was taken against
    it, so it cannot vanish because another device split the order differently."""
    checks = sorted(last.checks, key=lambda c: (c.seq, c.id))
    known = {check.id for check in checks}
    paid = {payment.check_id for payment in payments}
    kept = sorted(
        (check for check in other.checks if check.id not in known and check.id in paid),
        key=lambda c: (c.seq, c.id),
    )
    checks += kept
    if any(after.seq <= before.seq for before, after in pairwise(checks)):
        checks = [check.model_copy(update={"seq": n}) for n, check in enumerate(checks, 1)]
    if kept:
        # A kept check joins whatever split the last writer chose.
        equal = last.split_mode is SplitMode.equal
        parts = len(checks)
        checks = [
            check.model_copy(
                update={"equal_part": EqualPart(part=n, parts=parts) if equal else None}
            )
            for n, check in enumerate(checks, 1)
        ]
    return checks


def _last_event(order: Order, kind: OrderEventKind) -> dt.datetime:
    """When the device's trail says it happened; without that event, its last change."""
    return max((event.at for event in order.events if event.kind is kind), default=order.updated_at)


def _status(old: Order, new: Order) -> dict[str, object]:
    old_key = (old.reopen_count, _STATUS_RANK[old.status])
    new_key = (new.reopen_count, _STATUS_RANK[new.status])
    source = new if new_key > old_key else old
    closed_at, cancelled_at = source.closed_at, source.cancelled_at
    if new_key == old_key:  # the same step on both sides: its instant is set once
        closed_at = closed_at if closed_at is not None else new.closed_at
        cancelled_at = cancelled_at if cancelled_at is not None else new.cancelled_at
    # The tables require the instant of a close or a cancellation; never refuse the sale for it.
    if source.status is OrderStatus.closed and closed_at is None:
        closed_at = _last_event(source, OrderEventKind.closed)
    if source.status is OrderStatus.cancelled and cancelled_at is None:
        cancelled_at = _last_event(source, OrderEventKind.cancelled)
    return {
        "status": source.status,
        "reopen_count": source.reopen_count,
        "closed_at": closed_at,
        "cancelled_at": cancelled_at,
    }


def _combine(old: Order, new: Order) -> Order:
    """Merge `new` into `old`. `old` is what the server saw first. Combining a document with
    itself gives its canonical form: one entry per id, in order, amounts computed."""
    new_is_last = new.updated_at > old.updated_at
    last, other = (new, old) if new_is_last else (old, new)

    payments = _union(old.payments, new.payments, _merge_payment)
    payments.sort(key=lambda p: (p.created_at, p.id))
    events: list[OrderEvent] = _union(old.events, new.events, _keep_first)
    events.sort(key=lambda e: (e.at, e.id))
    checks = _merge_checks(last, other, payments)
    check_ids = {check.id for check in checks}

    def merge_line(mine: OrderLine, theirs: OrderLine) -> OrderLine:
        writer = theirs if new_is_last else mine
        return mine.model_copy(
            update={
                "sent_at": mine.sent_at if mine.sent_at is not None else theirs.sent_at,
                "void": mine.void if mine.void is not None else theirs.void,
                "check_id": writer.check_id,
                "discount": writer.discount,
            }
        )

    lines = [
        # A line the last writer never saw can point at a check it removed: it moves to the first.
        line if line.check_id in check_ids else line.model_copy(update={"check_id": checks[0].id})
        for line in _union(old.lines, new.lines, merge_line)
    ]
    lines.sort(key=lambda line: (line.created_at, line.id))

    merged_into = (
        old.merged_into_order_id
        if old.merged_into_order_id is not None
        else new.merged_into_order_id
    )
    return compute_order(
        old.model_copy(  # what is not named here is fixed at creation
            update={
                "channel": last.channel,
                "table_id": last.table_id,
                "table_label": last.table_label,
                "guests": last.guests,
                "assigned_to": last.assigned_to,
                "note": last.note,
                "discount": last.discount,
                "split_mode": last.split_mode,
                **_status(old, new),
                "merged_into_order_id": merged_into,
                "lines": lines,
                "checks": checks,
                "payments": payments,
                "events": events,
                "updated_at": max(old.updated_at, new.updated_at),
            }
        )
    )


def _amounts(order: Order) -> tuple[object, ...]:
    return (
        order.totals,
        {check.id: check.totals for check in order.checks},
        {line.id: line.amounts for line in order.lines},
    )


def _rejected(entity: PushEntity, id: UUID, message: str) -> PushResult:
    return PushResult(entity=entity, id=id, outcome=PushOutcome.rejected, message=message)


def _same_id(stored: _HasId | None, pushed: _HasId) -> None:
    """A mistake of the caller, not of a device: it loaded the wrong stored document."""
    if stored is not None and stored.id != pushed.id:
        raise ValueError(f"cannot merge {pushed.id} into {stored.id}: different documents")


def _finish[T: (Order, Shift)](
    entity: PushEntity,
    stored: T | None,
    merged: T,
    flags: set[SyncFlag],
    ctx: PushContext,
    stamped: dt.datetime,
) -> Merged[T]:
    merged = merged.model_copy(update={"flags": in_contract_order(flags)})
    if stored is not None and merged == stored:
        result = PushResult(
            entity=entity, id=stored.id, outcome=PushOutcome.unchanged, flags=stored.flags
        )
        return Merged(document=stored, result=result)
    # Only a document this push changed can be hurt by the device's clock.
    if clock_is_off(ctx, stamped):
        merged = merged.model_copy(
            update={"flags": in_contract_order({*flags, SyncFlag.clock_skew})}
        )
    outcome = PushOutcome.applied if stored is None else PushOutcome.merged
    result = PushResult(entity=entity, id=merged.id, outcome=outcome, flags=merged.flags)
    return Merged(document=merged, result=result)


def merge_order(stored: Order | None, pushed: Order, ctx: PushContext) -> Merged[Order]:
    """Merge a pushed order into the stored one (None when the server never saw this id)."""
    _same_id(stored, pushed)
    if pushed.location_id != ctx.location_id or (
        stored is not None and stored.location_id != ctx.location_id
    ):
        return Merged(None, _rejected(PushEntity.order, pushed.id, _OTHER_LOCATION))
    try:
        alone = _combine(pushed, pushed)
        merged = alone if stored is None else _combine(stored, pushed)
    except (ValueError, ArithmeticError):  # an amount beyond what the contract can carry
        message = "the order's amounts cannot be computed"
        return Merged(None, _rejected(PushEntity.order, pushed.id, message))

    # `pushed.flags` is never read: flags are set by the server and ignored on push.
    flags = set(stored.flags) if stored is not None else set()
    if _amounts(pushed) != _amounts(alone) or (
        stored is not None and changes_money_facts(stored, pushed)
    ):
        flags.add(SyncFlag.totals_mismatch)
    if stored is None and ctx.business_date_of is not None:
        # Fixed at creation, like the rest of the header: decided once, from `opened_at`.
        right = ctx.business_date_of(merged.opened_at)
        if merged.business_date != right:
            flags.add(SyncFlag.business_date_adjusted)
            merged = merged.model_copy(update={"business_date": right})
    if paid_into_closed_shift(stored, pushed, ctx):
        flags.add(SyncFlag.shift_closed)
    flags |= content_flags_of_order(merged, ctx)
    return _finish(PushEntity.order, stored, merged, flags, ctx, pushed.updated_at)


# Shifts and cash ------------------------------------------------------------------------------


def merge_shift(stored: Shift | None, pushed: Shift, ctx: PushContext) -> Merged[Shift]:
    """Merge a pushed shift. Its opening is fixed at creation and its close is set once."""
    _same_id(stored, pushed)
    if pushed.location_id != ctx.location_id or (
        stored is not None and stored.location_id != ctx.location_id
    ):
        return Merged(None, _rejected(PushEntity.shift, pushed.id, _OTHER_LOCATION))
    flags: set[SyncFlag] = set()
    if stored is None:
        merged = pushed
        if ctx.business_date_of is not None:
            right = ctx.business_date_of(merged.opened_at)
            if merged.business_date != right:
                flags.add(SyncFlag.business_date_adjusted)
                merged = merged.model_copy(update={"business_date": right})
    else:
        flags |= set(stored.flags)
        close = stored.close if stored.close is not None else pushed.close
        merged = stored.model_copy(
            update={
                "close": close,
                "status": ShiftStatus.open if close is None else ShiftStatus.closed,
                "updated_at": max(stored.updated_at, pushed.updated_at),
            }
        )
    flags |= content_flags_of_shift(merged, ctx)
    return _finish(PushEntity.shift, stored, merged, flags, ctx, pushed.updated_at)


def merge_cash_movement(
    stored: CashMovement | None,
    pushed: CashMovement,
    ctx: PushContext,
    shift: Shift | None = None,
) -> Merged[CashMovement]:
    """Append-only: the first version of an id wins. `shift` is the movement's shift when the
    server has it; it is how a movement of another location is recognized."""
    _same_id(stored, pushed)
    entity = PushEntity.cash_movement
    if shift is not None and shift.location_id != ctx.location_id:
        return Merged(None, _rejected(entity, pushed.id, _OTHER_LOCATION))
    if stored is not None:
        # The contract's CashMovement has no `flags`, so the engine cannot repeat the ones the
        # first push raised.
        result = PushResult(entity=entity, id=stored.id, outcome=PushOutcome.unchanged)
        return Merged(document=stored, result=result)
    result = PushResult(
        entity=entity,
        id=pushed.id,
        outcome=PushOutcome.applied,
        flags=in_contract_order(flags_of_cash_movement(pushed, ctx)),
    )
    return Merged(document=pushed, result=result)
