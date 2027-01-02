"""How the server merges one pushed document into the one it has.

The rules are docs/tamal/03-api-contract.md section 5. A document a device sends means "this
is what I know", never "this is all there is": something missing from a push is unknown to
that device, not deleted.

An order is merged part by part, and every part has a rule that does not care who arrives
first, so any number of devices end with the same order:

- Lines, payments and events are a union by id. What they are never changes.
- A fact with its own clock in `changed_at` (the table, the waiter, a discount, the check of
  a line, the hold of a line, the split) takes the value with the later clock. Each fact alone:
  a device that changed the note does not bring back an old table.
- A fact that is set once (`sent_at`, a void, a reversal, the instant of a close) keeps the
  earliest one.
- The status only moves forward, unless the order was reopened more times.
- A check stays in the order while a line, a payment or an invoice points at it.
- Amounts and check statuses are computed again with the money rules after merging.

Two parts settle a tie between equal clocks by comparing the values as text. Which value wins
means nothing; that every server picks the same one is the point.

Nothing here touches a database or the network: every function takes the stored document (or
None) and the pushed one, and returns what to store and what to answer.
"""

import datetime as dt
import json
from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from functools import partial
from typing import Protocol
from uuid import UUID

from pydantic import BaseModel

from tamal_contracts.common import MAX_COUNT
from tamal_contracts.money import compute_order
from tamal_contracts.pos import (
    CashMovement,
    Check,
    EqualPart,
    FiscalStatus,
    LineChangedAt,
    Order,
    OrderChangedAt,
    OrderEvent,
    OrderLine,
    OrderStatus,
    Payment,
    PaymentMethod,
    PinSession,
    Shift,
    ShiftClose,
    ShiftStatus,
    SplitMode,
    SyncFlag,
)
from tamal_contracts.sync import PushEntity, PushOutcome, PushRejection, PushResult
from tamal_pos_core.auto_join import NO_AUTO_JOIN, auto_join_of
from tamal_pos_core.cancel_cycle import approver_lost_void, cancelled_with_no_event
from tamal_pos_core.carried_voids import carried_voids
from tamal_pos_core.carry_follow import with_discounts_followed
from tamal_pos_core.change_method import CHANGE_METHOD_REASON
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.copy_of import births
from tamal_pos_core.event_proofs import unproven_events, with_event_marks
from tamal_pos_core.flags import (
    STICKY,
    changed_into_closed_shift,
    changes_money_facts,
    clock_is_off,
    flags_of_cash_movement,
    in_contract_order,
    paid_into_closed_shift,
    reopened_with_no_new_event,
    state_flags_of_order,
    state_flags_of_shift,
)
from tamal_pos_core.fold_receipts import FoldReceipts
from tamal_pos_core.future_clocks import filed_at, future_clocks_held
from tamal_pos_core.hand_overs import waiter_at
from tamal_pos_core.held_voids import held_voids_kept
from tamal_pos_core.identity import (
    Act,
    acts_of_cash_movement,
    all_proven,
    at_an_edge,
    lost_line_discounts,
    new_acts_of_order,
    new_acts_of_shift,
    recount_act,
    removed_without_a_trail,
    session_is_proven,
    signed_times,
    void_act,
)
from tamal_pos_core.merge_copies import MergedIn, copied_lines
from tamal_pos_core.merge_voids import MergeSight, moved_lines, moved_not_wasted
from tamal_pos_core.money_cap import lines_pass_cap, payments_pass_cap, warn_capped
from tamal_pos_core.pickup import with_pickup_due
from tamal_pos_core.prices import days_checked, rung_off_menu, with_verified_approvals
from tamal_pos_core.qr import made_by_a_device
from tamal_pos_core.quick_void import quick_void_lines
from tamal_pos_core.recount_pin import (
    RecountApproval,
    recount_approval,
    refuses_self_recount,
    unapproved_recount,
)
from tamal_pos_core.references import (
    redact_cash_movement,
    redact_order_texts,
    redact_shift_texts,
)
from tamal_pos_core.remakes import with_waste_costs
from tamal_pos_core.replaced import with_superseded
from tamal_pos_core.shift_values import (
    floats_the_shift_had,
    opening_of,
    received_now,
    same_close,
    seen_close,
    seen_opening,
    stands_as_recount,
    with_received,
)
from tamal_pos_core.sold_out import sold_out_sent
from tamal_pos_core.undo_charge import unvouched_undos


@dataclass(frozen=True, slots=True)
class Merged[T]:
    """The answer for one pushed document."""

    document: T | None
    """What the server holds for this id after the push; None when the push was rejected.
    When `changed` is False there is nothing to write."""

    result: PushResult

    backed_by: frozenset[UUID] = frozenset()
    """#481: the orders merged into this one whose lines alone kept it from `price_changed`
    (its copies are off the menu). A caller that fails to store one of them adds the flag."""

    @property
    def changed(self) -> bool:
        return self.result.outcome in (PushOutcome.applied, PushOutcome.merged)


_OTHER_LOCATION = "the document belongs to another location"
_WRONG = PushRejection.wrong_location
_STANDS_APPROVED = frozenset({RecountApproval.approved, RecountApproval.self_approved})
_SECOND = PushRejection.needs_second_manager
_SECOND_MANAGER = (
    "the closer allowed her own recount, but the location has another person with a PIN who "
    "may reopen, or she may not reopen herself"
)
_NEVER = dt.datetime.min.replace(tzinfo=dt.UTC)  # the clock of a fact nobody changed


class _HasId(Protocol):
    @property
    def id(self) -> UUID: ...


class _HasAt(Protocol):
    @property
    def at(self) -> dt.datetime: ...

    def model_dump_json(self, *, exclude: set[str] | None = None) -> str: ...


# The pieces every rule is made of -------------------------------------------------------------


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
    """What a fact is never changes: the version the server saw first stays."""
    return old


def _as_text(value: object) -> str:
    return json.dumps(value, sort_keys=True, default=str)


def _last_written[T](
    old: T,
    new: T,
    clock_of: Callable[[T], dt.datetime | None],
    value_of: Callable[[T], object],
) -> T:
    """The side that wrote a fact last. Equal clocks: the value that sorts last as text."""
    old_clock, new_clock = clock_of(old) or _NEVER, clock_of(new) or _NEVER
    if old_clock != new_clock:
        return new if new_clock > old_clock else old
    return new if _as_text(value_of(new)) > _as_text(value_of(old)) else old


def _earliest(old: dt.datetime | None, new: dt.datetime | None) -> dt.datetime | None:
    if old is None or new is None:
        return old if new is None else new
    return min(old, new)


def _earliest_fact[T: _HasAt](old: T | None, new: T | None) -> T | None:
    """A fact that is set once: the one that happened first stands. Same instant: the one that
    sorts first as text without its `at`, so the offset a device writes `at` in picks nothing
    (#626); only two that differ in nothing else are ordered by that offset, so the answer is
    the same whichever is `old`."""
    if old is None or new is None:
        return old if new is None else new
    # The instants are equal when the first key ties, so the second leaves `at` out.
    return min(
        old,
        new,
        key=lambda fact: (fact.at, fact.model_dump_json(exclude={"at"}), fact.model_dump_json()),
    )


def _before(fact_at: dt.datetime, subject_at: dt.datetime, ctx: PushContext) -> bool:
    """A fact older than what it acts on, by more than the clock tolerance. Not when the
    subject is dated in the future (past the server's clock by more than the tolerance): then
    it is the subject's clock that is wrong, and the real facts must not lose to it."""
    limit = ctx.clock_skew_tolerance
    if ctx.received_at is not None and subject_at - ctx.received_at > limit:
        return False
    return fact_at < subject_at - limit


def _without_facts_before_their_subject(
    stored: Order | None, pushed: Order, ctx: PushContext
) -> tuple[Order, bool]:
    """A void is not older than its line, nor a reversal than its payment (#296): one that is
    comes from a device whose clock was reset, and "the earliest stands" would put it in front
    of every real one. When the server already holds a void (or reversal) of that line (or
    payment), the pushed one is left out. When it holds none, the fact is kept, so the sale is
    never lost, and only flagged. Either way the caller raises `clock_skew`. The line's and the
    payment's own `created_at` is the stored one when there is one: a device cannot move it."""
    held_lines = {line.id: line for line in stored.lines} if stored is not None else {}
    held_payments = {pay.id: pay for pay in stored.payments} if stored is not None else {}
    flagged = False
    lines: list[OrderLine] = []
    for line in pushed.lines:
        known = held_lines.get(line.id)
        created = (known or line).created_at
        if line.void is not None and _before(line.void.at, created, ctx):
            flagged = True
            if known is not None and known.void is not None:
                line = line.model_copy(update={"void": None})
        lines.append(line)
    payments: list[Payment] = []
    for payment in pushed.payments:
        known_payment = held_payments.get(payment.id)
        created = (known_payment or payment).created_at
        if payment.reversal is not None and _before(payment.reversal.at, created, ctx):
            flagged = True
            if known_payment is not None and known_payment.reversal is not None:
                payment = payment.model_copy(update={"reversal": None})
        payments.append(payment)
    if not flagged:
        return pushed, False
    return pushed.model_copy(update={"lines": lines, "payments": payments}), True


def _table_cash_checked(
    stored: Order | None, pushed: Order, ctx: PushContext
) -> tuple[Order, bool]:
    """#1449 (proposed): a payment the server does not hold yet keeps `at_table` only when it is
    cash taken by someone whose cash at the table is theirs to hand over (`ctx.table_cash_staff`).
    Otherwise it is stored as plain drawer cash, so the cashier's count shows it. A payment the
    server holds keeps what it has (a set-once fact, `_merge_payment`). True with the order when
    a mark was cleared (#1474: the order is flagged `table_cash_cleared`, so the device hears
    that its copy differs)."""
    allowed = ctx.table_cash_staff
    if allowed is None:
        return pushed, False
    held = {pay.id for pay in stored.payments} if stored is not None else set()
    bad = [
        pay
        for pay in pushed.payments
        if pay.at_table
        and pay.id not in held
        and (pay.method is not PaymentMethod.cash or pay.created_by not in allowed)
    ]
    if not bad:
        return pushed, False
    ids = {pay.id for pay in bad}
    payments = [
        pay.model_copy(update={"at_table": False}) if pay.id in ids else pay
        for pay in pushed.payments
    ]
    return pushed.model_copy(update={"payments": payments}), True


def _change_cash_checked(
    stored: Order | None, merged: Order, ctx: PushContext
) -> tuple[Order, bool]:
    """#1829 (proposed): the new cash of a "Cambiar forma de pago" (`replaces_payment_id`) the
    server does not hold yet keeps `at_table` only when its `created_by` held the table when the
    guest paid (`waiter_at` its `created_at`), as the tablet sets it: else the tip would be in
    her hand while it is owed to the waiter who held the table. Read on the merged order with
    the server's marks: its header is the server's, a held hand-over a push leaves out still
    counts, and a new one counts only once proven (#1602). True with the order when a mark was
    cleared (`table_cash_cleared`, #1474)."""
    if ctx.table_cash_staff is None:
        return merged, False
    held = {pay.id for pay in stored.payments} if stored is not None else set()
    # the replaced payment held: who held the table then is in the events the server holds (a
    # hand-over before a payment came with it), so one this push brings, backdated, moves
    # nothing; both new (one offline push): its proven hand-overs count
    known = {event.id for event in stored.events} if stored is not None else set()
    as_held = merged.model_copy(update={"events": [e for e in merged.events if e.id in known]})
    bad = {
        pay.id
        for pay in merged.payments
        if pay.at_table
        and pay.id not in held
        and pay.replaces_payment_id is not None
        and waiter_at(as_held if pay.replaces_payment_id in held else merged, pay.created_at)
        != pay.created_by
    }
    if not bad:
        return merged, False
    payments = [
        pay.model_copy(update={"at_table": False}) if pay.id in bad else pay
        for pay in merged.payments
    ]
    return merged.model_copy(update={"payments": payments}), True


def _reversal_devices_stamped(
    stored: Order | None, pushed: Order, ctx: PushContext
) -> tuple[Order, bool]:
    """#1485 (proposed): a reversal carries the device it was made on (`PaymentReversal.
    device_id`), and only the server says which: one it holds keeps its own (a device that sends
    it back with another device, or none, changes nothing); any other is the pushing device's,
    whatever was sent. A waiter's cash reversed on its drawer's register was paid back from the
    drawer (`table_cash`). The server's own facts (a QR refund, `ctx.server_made`) name none.
    #1560 (proposed, recommended default): once the server holds a reversal, its stamp stays
    (a null one from before v0.93.0 too), even when a later push brings a different reversal of
    the payment with an earlier `at` that replaces it (set once, earliest wins): the stamp
    records the server's first receipt, so a register cannot claim a refund another one made by
    dating its own earlier. True with the order when such a different reversal came from another
    device than the stamped one, any device for a null stamp (the order is flagged
    `totals_mismatch`, in either order of arrival)."""
    if ctx.server_made:
        return pushed, False
    held = (
        {pay.id: pay.reversal for pay in stored.payments if pay.reversal is not None}
        if stored is not None
        else {}
    )
    changed = disagreed = False
    payments = []
    for pay in pushed.payments:
        sent = pay.reversal
        if sent is not None:
            kept = held.get(pay.id)
            same = kept is not None and kept.model_copy(update={"device_id": None}) == (
                sent.model_copy(update={"device_id": None})
            )
            # #1560: a held stamp stays, a null one (before v0.93.0) too; a different reversal
            # from another device than the stamped one (any, for a null stamp) is flagged
            device = ctx.device_id if kept is None else kept.device_id
            # #1829 (proposed): a "Cambiar forma de pago" reversal is not re-dated by any device,
            # its own included: an earlier `at` would move the change before its drawer's close
            if (
                kept is not None
                and not same
                and (
                    ctx.device_id != kept.device_id
                    or CHANGE_METHOD_REASON in (sent.reason_code, kept.reason_code)
                )
            ):
                disagreed = True
            if sent.device_id != device:
                pay = pay.model_copy(
                    update={"reversal": sent.model_copy(update={"device_id": device})}
                )
                changed = True
        payments.append(pay)
    return (pushed.model_copy(update={"payments": payments}) if changed else pushed), disagreed


def _fields(*names: str) -> Callable[[BaseModel], object]:
    return lambda model: model.model_dump(mode="json", include=set(names))


def _clock(name: str) -> Callable[[Order | OrderLine], dt.datetime | None]:
    """Reads one clock of `changed_at`."""

    def read(side: Order | OrderLine) -> dt.datetime | None:
        at: dt.datetime | None = getattr(side.changed_at, name)
        return at

    return read


# Orders ---------------------------------------------------------------------------------------

# The facts with a clock: its name in `changed_at`, and the fields it covers.
# TODO: #1889 flag a change of note, guests or name by a person without `pos.sell`.
_ORDER_FACTS: Mapping[str, tuple[str, ...]] = {
    "table": ("table_id", "table_label"),
    "guests": ("guests",),
    "assigned_to": ("assigned_to",),
    "note": ("note",),
    "name": ("name",),
    "channel": ("channel",),
    "discount": ("discount",),
    "pickup": ("pickup_at",),  # #1649; `pickup_due_at` is the server's (`pickup.with_pickup_due`)
}
# #1618: the checks that share a dish are part of its `check` fact, so they move with `check_id`.
_LINE_FACTS: Mapping[str, tuple[str, ...]] = {
    "check": ("check_id", "share_check_ids"),
    "discount": ("discount",),
    "hold": ("held",),  # #1714 "En espera"; it holds nothing once sent (`line_hold.on_hold`)
}

# "Open, then closed or cancelled." When one device closed (it was paid) and another cancelled
# the same order, the sale wins.
_STATUS_RANK = {OrderStatus.open: 0, OrderStatus.cancelled: 1, OrderStatus.closed: 2}
_FISCAL_RANK = {
    FiscalStatus.none: 0,
    FiscalStatus.requested: 1,
    FiscalStatus.in_global: 2,
    FiscalStatus.stamped: 3,
}


def _merge_facts[T: (Order, OrderLine)](
    old: T, new: T, facts: Mapping[str, tuple[str, ...]]
) -> tuple[dict[str, object], dict[str, dt.datetime | None]]:
    """Each fact from the side that wrote it last: the new field values, and their clocks."""
    values: dict[str, object] = {}
    clocks: dict[str, dt.datetime | None] = {}
    for name, fields in facts.items():
        clock = _clock(name)
        writer = _last_written(old, new, clock, _fields(*fields))
        clocks[name] = clock(writer)
        values.update({field: getattr(writer, field) for field in fields})
    return values, clocks


def _sent_round(old: OrderLine, new: OrderLine) -> UUID | None:
    """The round id travels with `sent_at` (#1261): the side that sent first keeps its round
    (the same instant: the smaller id, a side with one before a side with none), so every order
    of arrival ends with the same one."""
    if old.sent_at is None and new.sent_at is None:
        return None  # a round id with no send means nothing: arrival order must not matter
    if old.sent_at is None or new.sent_at is None:
        return (old if new.sent_at is None else new).round_id
    if old.sent_at != new.sent_at:
        return (old if old.sent_at < new.sent_at else new).round_id
    ids = [x for x in (old.round_id, new.round_id) if x is not None]
    return min(ids, default=None)


def _merge_line(old: OrderLine, new: OrderLine) -> OrderLine:
    values, clocks = _merge_facts(old, new, _LINE_FACTS)
    return old.model_copy(  # what is not named here is what the line is: fixed
        update={
            **values,
            "changed_at": LineChangedAt(**clocks),
            "sent_at": _earliest(old.sent_at, new.sent_at),
            "round_id": _sent_round(old, new),
            "void": _earliest_fact(old.void, new.void),
        }
    )


def _merge_payment(old: Payment, new: Payment) -> Payment:
    return old.model_copy(update={"reversal": _earliest_fact(old.reversal, new.reversal)})


def _split_of(order: Order) -> object:
    members = sorted((check.seq, str(check.id)) for check in order.checks if check.in_split)
    return [order.split_mode.value, members]


def _merge_checks(
    old: Order, new: Order, split: Order, lines: Sequence[OrderLine], payments: Sequence[Payment]
) -> list[Check]:
    """The checks of the split that was written last, then every other check something still
    points at. Nothing is moved to make a split fit: a line and a payment keep their check."""
    known = _first_by_id([*old.checks, *new.checks])  # a check's label is fixed: first seen
    fiscal = {key: check.fiscal_status for key, check in known.items()}
    for check in (*old.checks, *new.checks):
        fiscal[check.id] = max(fiscal[check.id], check.fiscal_status, key=_FISCAL_RANK.__getitem__)

    members = sorted((check for check in split.checks if check.in_split), key=lambda c: c.seq)
    member_ids = {check.id for check in members}
    in_use = {line.check_id for line in lines} | {payment.check_id for payment in payments}
    in_use |= {key for line in lines for key in line.share_check_ids}  # #1618
    in_use |= {key for key, status in fiscal.items() if status is not FiscalStatus.none}
    last_seq = members[-1].seq
    numbered = [(check.id, check.seq, True) for check in members]
    numbered += [(key, last_seq + n, False) for n, key in enumerate(sorted(in_use - member_ids), 1)]
    if any(seq > MAX_COUNT for _, seq, _ in numbered):
        raise ValueError("a check would get a number beyond what the contract can carry")

    equal = split.split_mode is SplitMode.equal
    return [
        known[key].model_copy(
            update={
                "seq": seq,
                "in_split": in_split,
                "fiscal_status": fiscal[key],
                "equal_part": EqualPart(part=n, parts=len(numbered)) if equal else None,
            }
        )
        for n, (key, seq, in_split) in enumerate(numbered, 1)
    ]


def _status(old: Order, new: Order) -> dict[str, object]:
    old_step = (old.reopen_count, _STATUS_RANK[old.status])
    new_step = (new.reopen_count, _STATUS_RANK[new.status])
    ahead = new if new_step > old_step else old
    closed_at, cancelled_at = ahead.closed_at, ahead.cancelled_at
    if new_step == old_step:  # the same step on both sides: its instant is the earliest one
        closed_at = _earliest(old.closed_at, new.closed_at)
        cancelled_at = _earliest(old.cancelled_at, new.cancelled_at)
    return {
        "status": ahead.status,
        "reopen_count": ahead.reopen_count,
        "closed_at": closed_at,
        "cancelled_at": cancelled_at,
    }


def _merged_into(old: Order, new: Order) -> UUID | None:
    """Set once. It carries no instant, so two different answers are settled by the id."""
    targets = [x for x in (old.merged_into_order_id, new.merged_into_order_id) if x is not None]
    return min(targets, default=None)


def _join(old: Order, new: Order) -> Order:
    """Merge two versions of an order. For devices that follow the contract the result does
    not depend on which one is `old`. Only when two versions of something that can never
    change disagree (a broken client) does `old`, what the server saw first, decide.
    Joining a document with itself gives its canonical form: one entry per id, in order,
    amounts computed."""
    events: list[OrderEvent] = _union(old.events, new.events, _keep_first)
    events.sort(key=lambda e: (e.at, e.id))
    lines = _union(old.lines, new.lines, _merge_line)
    lines.sort(key=lambda line: (line.created_at, line.id))
    # TM-2184: a carried discount follows a later change of the line it replaces.
    lines = with_discounts_followed(lines)
    # Of the lines that replaced one another, one counts; a copy as born (#1445).
    lines = with_superseded(lines, births(events, old.id))
    payments = _union(old.payments, new.payments, _merge_payment)
    payments.sort(key=lambda p: (p.created_at, p.id))
    merged_into = _merged_into(old, new)

    values, clocks = _merge_facts(old, new, _ORDER_FACTS)
    split = _last_written(old, new, lambda order: order.changed_at.split, _split_of)
    return compute_order(
        old.model_copy(  # what is not named here is fixed at creation
            update={
                **values,
                **_status(old, new),
                "split_mode": split.split_mode,
                "changed_at": OrderChangedAt(**clocks, split=split.changed_at.split),
                "merged_into_order_id": merged_into,
                "lines": lines,
                "checks": _merge_checks(old, new, split, lines, payments),
                "payments": payments,
                "events": events,
                "updated_at": max(old.updated_at, new.updated_at),
            }
        )
    )


def _amounts_differ(device: Order, server: Order) -> bool:
    """The amounts the device wrote are not the ones the money rules give for its document."""
    lines = {line.id: line.amounts for line in device.lines}
    checks = {check.id: check.totals for check in device.checks}
    return (
        device.totals != server.totals
        or any(lines[line.id] != line.amounts for line in server.lines)
        or any(checks[check.id] != check.totals for check in server.checks)
    )


def _rejected(entity: PushEntity, id: UUID, code: PushRejection, message: str) -> PushResult:
    return PushResult(
        entity=entity, id=id, outcome=PushOutcome.rejected, code=code, message=message
    )


def _unproven(
    acts: list[Act],
    ctx: PushContext,
    signed: Mapping[tuple[str, UUID], dt.datetime] | None = None,
) -> bool:
    """Someone the pushed document names has no PIN session or no authorization proof behind
    them on the device that is pushing. Not asked when the server checks no PIN proofs.
    `signed` (#1023): the instants of the authorizations as the device wrote them, for a
    document whose far-off instants were held at the calendar's edge: a proof signs these."""
    if ctx.proof_keys is UNCHECKED:
        return False
    if signed:
        acts = [
            replace(a, signed_at=signed[(a.subject, a.subject_id)])
            if a.authorized_by is not None
            and a.subject_id is not None
            and at_an_edge(a.at)
            and (a.subject, a.subject_id) in signed
            else a
            for a in acts
        ]
    return not all_proven(
        acts,
        device_id=ctx.device_id,
        sessions=ctx.pin_sessions,
        proof_keys=ctx.proof_keys,
        session_max=ctx.pin_session_max,
        received_at=ctx.received_at,
        arrival_slack=ctx.clock_skew_tolerance,
    )


def _proven(
    act: Act,
    *,
    ctx: PushContext,
    signed: Mapping[tuple[str, UUID], dt.datetime] | None = None,
    floor: dt.datetime | None = None,
) -> bool:
    return not _unproven([replace(act, not_before=floor)], ctx, signed)


def _price_times(sent: Order) -> dict[UUID, dt.datetime]:
    """#1023: the instants of the price approvals as the device wrote them, by line id; a line
    id named twice has none, so no proof is moved to another line."""
    times: dict[UUID, dt.datetime] = {}
    twice: set[UUID] = set()
    for line in sent.lines:
        if line.price_approval is None:
            continue
        if line.id in times:
            twice.add(line.id)
        times[line.id] = line.price_approval.at
    return {id: at for id, at in times.items() if id not in twice}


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
    """`flags` are the ones this push or the merged document raise. The ones that record
    something that happened (`STICKY`) are also kept from the stored document; the ones that
    describe the document are not: they go away when the document is right again."""
    if stored is not None:
        flags = flags | (set(stored.flags) & STICKY)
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


def merge_order(
    stored: Order | None,
    pushed: Order,
    ctx: PushContext,
    *,
    merged_in: Sequence[MergedIn] = (),
    sight: MergeSight | None = None,
    signed: Order | None = None,
) -> Merged[Order]:
    """Merge a pushed order into the stored one (None when the server never saw this id).
    `signed` (#1023): `pushed` before its far-off instants were held at the calendar's edge;
    the managers' proofs on it sign the instants as the device wrote them.
    `merged_in`: the orders merged into it, whose lines back the copies a table merge made
    (#481, `merge_copies`). `sight`: what the whole push brings (`push.merge_push` works it
    out), where a merge's copies are looked for (#626, `merge_voids.moved_lines`); None: no
    copy in sight, nothing moved."""
    _same_id(stored, pushed)
    if pushed.location_id != ctx.location_id or (
        stored is not None and stored.location_id != ctx.location_id
    ):
        return Merged(None, _rejected(PushEntity.order, pushed.id, _WRONG, _OTHER_LOCATION))
    # #862: no card number or CLABE is kept, in what the device sent or in what the server holds.
    # `held` stays as stored: `_finish` compares the merge with it, so a document that held a
    # number is written again, masked.
    held = stored
    if signed is not None:
        ctx = replace(ctx, signed_price_at=_price_times(signed))
    typed = pushed  # a manager's proof of a discount signs the words they saw (#920)
    pushed, redacted = redact_order_texts(pushed)
    if stored is not None:
        stored, held_one = redact_order_texts(stored)
        redacted = redacted or held_one
    pushed, table_cash_cleared = _table_cash_checked(stored, pushed, ctx)
    pushed, reversal_disagreed = _reversal_devices_stamped(stored, pushed, ctx)
    as_sent = pushed
    pushed, reset_clock = _without_facts_before_their_subject(stored, pushed, ctx)
    # TM-2153 (proposed): a clock of `changed_at` past the server's never beats one it holds
    held_clocks = future_clocks_held(
        stored, pushed, ctx, order_facts=_ORDER_FACTS, line_facts=_LINE_FACTS
    )
    future_clock, pushed = held_clocks is not pushed, held_clocks
    try:
        alone = _join(pushed, pushed)
        # The device's amounts are checked against its own document, a dropped void included
        # (and a change TM-2153 did not let stand).
        sent_alone = _join(as_sent, as_sent) if reset_clock or future_clock else alone
        merged = alone if stored is None else _join(stored, pushed)
    except (ValueError, ArithmeticError):  # an amount beyond what the contract can carry
        message = "the order's amounts cannot be computed"
        code = PushRejection.out_of_range
        return Merged(None, _rejected(PushEntity.order, pushed.id, code, message))
    merged = with_verified_approvals(stored, merged, ctx)  # the server's mark (#796)
    # #1649 (proposed): the pickup time on the server's clock, worked out once per change
    merged = with_pickup_due(stored, merged, ctx)

    # A merge's voids of lines it moved to the other order in this push are no waste (#612,
    # #626).
    if sight is not None:
        moved = moved_lines(merged, sight, ctx.clock_skew_tolerance)
        merged = merged.model_copy(update={"lines": moved_not_wasted(merged.lines, moved)})
    # `pushed.flags` is never read: flags are set by the server and ignored on push.
    flags: set[SyncFlag] = {SyncFlag.clock_skew} if reset_clock else set()
    if table_cash_cleared:  # #1474: a mark that stays (`STICKY`)
        flags.add(SyncFlag.table_cash_cleared)
    if reversal_disagreed:  # #1560: another device's different reversal (`STICKY`)
        flags.add(SyncFlag.totals_mismatch)
    if _amounts_differ(as_sent, sent_alone) or (
        stored is not None and changes_money_facts(stored, pushed)
    ):
        flags.add(SyncFlag.totals_mismatch)
    if past_cap := [*payments_pass_cap(merged), *lines_pass_cap(merged)]:
        # #972, #975: the payments or the lines together pass the cap. The order is stored with
        # its sums at the cap, flagged for a person, never refused.
        flags.add(SyncFlag.totals_mismatch)
        warn_capped("order merge", past_cap, location_id=ctx.location_id, order_id=merged.id)
    if stored is None and ctx.business_date_of is not None:
        # Fixed at creation, like the rest of the header: decided once, from `opened_at`, or
        # from the server's clock when the device's is off (TM-2153).
        right = ctx.business_date_of(filed_at(merged.opened_at, pushed.updated_at, ctx))
        if merged.business_date != right:
            flags.add(SyncFlag.business_date_adjusted)
            merged = merged.model_copy(update={"business_date": right})
    if paid_into_closed_shift(stored, pushed, ctx) or changed_into_closed_shift(
        stored, merged, ctx
    ):
        flags.add(SyncFlag.shift_closed)
    # A void or reversal is dropped only when the server already holds one, so it is no new
    # act either way: `as_sent` and `pushed` give the same acts here (#493).
    # TM-2184: the line discounts the merge did not keep, once, on the document as held (#1023:
    # far-off instants at the edge, as in `merged`), for both readings of the acts below.
    lost = lost_line_discounts(as_sent, merged)
    signed_at: dict[tuple[str, UUID], dt.datetime] = {}
    if signed is not None:
        sent_masked, _ = redact_order_texts(signed)
        signed_at = signed_times(
            new_acts_of_order(stored, sent_masked, typed=signed, merged=merged, lost=lost)
        )
        # #1026: a void that replaces one the server holds is no new act, but its manager's
        # proof signs the instant the device wrote too. A line named twice has no entry.
        held_void = {x.id for x in stored.lines if x.void is not None} if stored else set()
        named = Counter(x.id for x in sent_masked.lines)
        replacing = [
            void_act(x.id, x.void)
            for x in sent_masked.lines
            if x.id in held_void and named[x.id] == 1 and x.void is not None
        ]
        signed_at = {**signed_times(replacing), **signed_at}
    # #1092 (proposed): no act of an order the server holds is stamped before it was opened
    # (less twice the clock skew tolerance: two tablets each within it can be that far apart),
    # so a person's old PIN session cannot cover one. A void replacing a held one is held to the
    # same floor.
    # #1098 (proposed): an act stamped inside the order's life, and a new order's own `opened_at`,
    # still need the server's clock (`ctx.received_at`) to be inside the covering session's
    # window (`all_proven`), which no tablet can move.
    new_acts = new_acts_of_order(stored, as_sent, typed=typed, merged=merged, lost=lost)
    floor = None
    if stored is not None and not at_an_edge(stored.opened_at):
        floor = stored.opened_at - 2 * ctx.clock_skew_tolerance
    new_acts = [replace(a, not_before=floor) for a in new_acts]
    if _unproven(new_acts, ctx, signed_at):
        flags.add(SyncFlag.identity_unverified)
    # #1575 (proposed): and which new event it was, so a forged cook's "Listo" or "Revisado"
    # counts on no screen while the real ones still do (set once, the server's).
    unproven = unproven_events(new_acts, lambda act: not _unproven([act], ctx, signed_at))
    merged = with_event_marks(  # #1580: and vouches; #1602: and hand-overs
        stored, merged, unproven, ctx.staff,
        received_at=ctx.received_at, tolerance=ctx.clock_skew_tolerance,
        closed_shifts=frozenset(ctx.closed_shifts),  # #1810: the server's record, not a clock
    )  # fmt: skip
    merged, change_cash_cleared = _change_cash_checked(stored, merged, ctx)
    if change_cash_cleared:  # #1474: a mark that stays (`STICKY`)
        flags.add(SyncFlag.table_cash_cleared)
    # #1597 (proposed): what a new remake's dish cost, the server's like the mark (set once)
    merged = with_waste_costs(stored, merged, ctx.remake_cost_on)
    # #920: a discount that is gone with no `discount_removed` event of its own names nobody.
    # Like every act check, asked only where the server checks PIN proofs.
    if ctx.proof_keys is not UNCHECKED and removed_without_a_trail(stored, merged):
        flags.add(SyncFlag.identity_unverified)
    # A void the server holds changes only with a proven void of this push (#620). Not asked
    # when the server checks no PIN proofs, like every act.
    if ctx.proof_keys is not UNCHECKED:
        merged, held_back = held_voids_kept(
            stored,
            pushed,
            merged,
            partial(_proven, ctx=ctx, signed=signed_at, floor=floor),
            ctx.staff,
        )
        if held_back:
            flags.add(SyncFlag.identity_unverified)
    # A table merge's copies are checked against the lines they came from, not the menu (#481).
    copies = copied_lines(
        stored, merged, merged_in, days=days_checked(merged, ctx),
        tolerance=ctx.clock_skew_tolerance,
    )  # fmt: skip
    rung = merged.model_copy(update={"lines": [x for x in merged.lines if x.id not in copies]})
    backed_by: frozenset[UUID] = frozenset()
    if rung_off_menu(stored, rung, ctx):  # on the server's business date (#310)
        flags.add(SyncFlag.price_changed)
    elif copies and rung_off_menu(stored, merged, ctx):
        backed_by = frozenset(source.id for source in merged_in)
    # #1626 (proposed): a dish sent while the location held it agotado; a join's copies were
    # sent with the line they copy, which is checked on its own order.
    if ctx.sold_out is not None and sold_out_sent(
        stored, rung, ctx.sold_out, ctx.sold_out_ends or {}
    ):
        flags.add(SyncFlag.sold_out_sent)
    # A reopening nobody is named for stays held through the sticky `identity_unverified` (where
    # proofs are checked); `permission_missing` alone clears once later events cover the count
    # (#837).
    # Like every act check: asked only when the server has the staff list or checks PIN proofs.
    if reopened_with_no_new_event(stored, merged):
        if ctx.staff is not None:
            flags.add(SyncFlag.permission_missing)
        if ctx.proof_keys is not UNCHECKED:
            flags.add(SyncFlag.identity_unverified)
    # A cancel of a check something came of, with no manager's `cancelled` event of its cycle
    # to check `pos.void` for, is held the same way (#1088, #1090); a late event clears
    # `permission_missing`.
    if cancelled_with_no_event(merged, ctx.staff):
        if ctx.staff is not None:
            flags.add(SyncFlag.permission_missing)
        # #1094: a manager who lost `pos.void` since his approval was stored and checked holds
        # it by `permission_missing` alone, which ends when the permission comes back.
        if ctx.proof_keys is not UNCHECKED and not approver_lost_void(stored, merged, ctx.staff):
            flags.add(SyncFlag.identity_unverified)
    auto = auto_join_of(merged, sight) if sight is not None else NO_AUTO_JOIN
    # #1444: a person's void a join carried to the copy of the same dish needs no new PIN.
    carried = carried_voids(
        merged,
        sight,
        stored,
        ctx.staff,
        partial(_proven, ctx=ctx),
        ctx.clock_skew_tolerance,
        device=ctx.device_id,
        receipts=FoldReceipts(ctx.voids_received, ctx.events_received),  # #1539 items 4 and 7
    )
    # #2049: a waiter's quick void of her own dish, seconds after Enviar, needs no `pos.void`.
    auto = replace(auto, lines=auto.lines | carried | quick_void_lines(stored, merged, ctx))
    # #1334: a no-PIN undo the server received too long after the payment is stored, never
    # refused, and held `permission_missing` like any act without its permission.
    flags |= state_flags_of_order(merged, ctx, auto, unvouched_undos(stored, merged, ctx))
    # #879: only the server makes a `qr` payment, its events or its reversal (section 5.10).
    # The mark `device_qr_fact` is sticky (carried from `stored` by `_finish`) and the hold rides
    # on it, so it ends with its own cause and no other (#903).
    if not ctx.server_made and made_by_a_device(stored, merged):
        flags.add(SyncFlag.device_qr_fact)
    if SyncFlag.device_qr_fact in flags or (
        stored is not None and SyncFlag.device_qr_fact in stored.flags
    ):
        flags.add(SyncFlag.permission_missing)
    if redacted:
        flags.add(SyncFlag.reference_redacted)
    done = _finish(PushEntity.order, held, merged, flags, ctx, pushed.updated_at)
    return replace(done, backed_by=backed_by) if backed_by and done.changed else done


# Shifts and cash ------------------------------------------------------------------------------


def merge_shift(stored: Shift | None, pushed: Shift, ctx: PushContext) -> Merged[Shift]:
    """Merge a pushed shift. Its opening is fixed at creation; of two closes, the earliest
    stands. Each device's first and latest opening and close are kept in `received`
    (`shift_values.with_received`), and the standing recount apart in `recount` (#362). One
    never seen before that differs from the kept one raises `sync_conflict`, which stays until
    a person clears it (#293), unless it is a qualifying recount (#363)."""
    _same_id(stored, pushed)
    if pushed.location_id != ctx.location_id or (
        stored is not None and stored.location_id != ctx.location_id
    ):
        return Merged(None, _rejected(PushEntity.shift, pushed.id, _WRONG, _OTHER_LOCATION))
    # `received`, `recount` and `resolution` are the server's, like flags: what a device sends
    # is ignored.
    pushed = pushed.model_copy(update={"received": [], "recount": None, "resolution": None})
    # #912: no card number or CLABE is kept in a shift's texts, sent or held. `held` stays as
    # stored: `_finish` compares the merge with it, so a shift that held a number is written
    # again, masked; masking both sides first keeps the same close from looking like a new one.
    held = stored
    # #175: a manager's proof of a recount signs its reason as the tablet sent it
    typed_close = pushed.close
    pushed, redacted = redact_shift_texts(pushed)
    if stored is not None:
        stored, held_one = redact_shift_texts(stored)
        redacted = redacted or held_one
    if refuses_self_recount(stored, pushed, ctx):
        # TM-2264 (proposed, "recuento-marcado"): the closer allowed her own recount while her
        # location has another person with a PIN who may reopen (the server's records, never the
        # tablet's): refused before anything is stored; a manager's act, not a sale. Both sides
        # masked first (#912), so a close the server holds is never taken for a new one.
        return Merged(None, _rejected(PushEntity.shift, pushed.id, _SECOND, _SECOND_MANAGER))
    flags: set[SyncFlag] = set()
    if redacted:
        flags.add(SyncFlag.reference_redacted)
    opened_at = pushed.opened_at if stored is None else stored.opened_at
    reset_close = pushed.close is not None and _before(pushed.close.at, opened_at, ctx)
    if reset_close:
        # A close older than the opening is a reset device clock (#296): it would beat the
        # real count under "the earliest close stands". Against a close the server already
        # holds it never stands (see `_merge_stored_shift`) but is still recorded in
        # `received`, so a person can pick it; with none held it is kept, so the count is
        # never lost. The shift is flagged either way.
        flags.add(SyncFlag.clock_skew)
    if _unproven(new_acts_of_shift(stored, pushed), ctx):
        flags.add(SyncFlag.identity_unverified)
    # #175 review: a close the server takes as the first one that names a manager's approval (a
    # recount sent before the close it follows: only a modified tablet) has that proof checked
    # too, so the corte never names an approver nobody proved. Against a held close,
    # `_merge_stored_shift` checks it.
    if (
        pushed.close is not None
        and pushed.close.authorized_by is not None
        and (stored is None or stored.close is None)
        and _unproven([recount_act(pushed.id, pushed.close, typed_close)], ctx)
    ):
        flags.add(SyncFlag.identity_unverified)
    if pushed.close is not None:
        # `difference` is counted_cash - expected_cash by definition (ShiftClose). The count
        # and the device's expected cash are stored as sent; a device whose difference says
        # otherwise is wrong about its own amounts, like an order's totals.
        # A close with no denominations is stored as sent and flagged for a person (#718): a
        # close already happened on the tablet, so refusing it would leave the shift open here
        # for ever. A counted empty drawer is a row with count 0.
        # Raised once, when the server first sees the close: a person clears the flag (#732), and
        # a tablet that sends the same close again must not raise it anew.
        # (Seen as the server stores it: with its own `difference`.)
        sent_close = pushed.close
        difference = sent_close.counted_cash - sent_close.expected_cash
        wrong = sent_close.difference != difference
        if wrong:
            sent_close = sent_close.model_copy(update={"difference": difference})
            pushed = pushed.model_copy(update={"close": sent_close})
        # A close that says it was summed from a float the shift never had (not the opening's,
        # not another device's opening, not a clearance's) is stored and flagged too (#841).
        # Only the latest clearance is kept, so an older one a device pulled can be flagged
        # here; a person looks, and clears it.
        foreign_float = sent_close.opening_float is not None and sent_close.opening_float not in {
            pushed.opening_float,
            *(() if stored is None else floats_the_shift_had(stored)),
        }
        if (wrong or foreign_float or not sent_close.counted) and (
            stored is None or not seen_close(stored, sent_close)
        ):
            flags.add(SyncFlag.totals_mismatch)
    if stored is None:
        merged = pushed.model_copy(
            update={"received": received_now(pushed, ctx, opening=True, close=True)}
        )
        if ctx.business_date_of is not None:
            right = ctx.business_date_of(filed_at(merged.opened_at, pushed.updated_at, ctx))
            if merged.business_date != right:
                flags.add(SyncFlag.business_date_adjusted)
                merged = merged.model_copy(update={"business_date": right})
    else:
        merged = _merge_stored_shift(
            stored, pushed, ctx, flags, reset_close=reset_close, typed_close=typed_close
        )
    flags |= state_flags_of_shift(merged, ctx)
    # #175 (proposed, "recontar-pin"): a recount by the closer that no other manager allowed
    if ctx.staff is not None and unapproved_recount(merged, ctx.staff):
        flags.add(SyncFlag.permission_missing)
    return _finish(PushEntity.shift, held, merged, flags, ctx, pushed.updated_at)


def _merge_stored_shift(
    stored: Shift,
    pushed: Shift,
    ctx: PushContext,
    flags: set[SyncFlag],
    *,
    reset_close: bool,
    typed_close: ShiftClose | None,
) -> Shift:
    """Adds to `flags` what the push raises. The opening (`device_id`, `opened_at`,
    `opened_by`, `opening_float`; not `business_date`, which the server may have adjusted) is
    the first one; the close the earliest, or the stored one when the pushed is the same.
    A close of a reset clock (`reset_close`, #296) against a stored close neither stands as
    the close nor as a recount: it is recorded in `received` and holds the shift."""
    reset_close = reset_close and stored.close is not None
    new_opening = not seen_opening(stored, opening_of(pushed))
    close = pushed.close
    new_close = close is not None and not seen_close(stored, close)
    held = new_opening or SyncFlag.sync_conflict in stored.flags
    stands = False
    if new_close and close is not None and stored.close is not None:
        # A close the stored shift does not have yet is checked by `new_acts_of_shift`. #175: a
        # manager's approval of a recount must be the proof of that very recount.
        proven = not _unproven([recount_act(pushed.id, close, typed_close)], ctx)
        if not proven:
            flags.add(SyncFlag.identity_unverified)
        # TM-2264: a self-approved one got here only because its closer is alone at the location
        approved = recount_approval(close, stored.close.by, ctx.staff) in _STANDS_APPROVED
        stands = not reset_close and stands_as_recount(
            stored, close, ctx, held=held, proven=proven, approved=approved
        )
        held = held or not stands
    if held:
        flags.add(SyncFlag.sync_conflict)
    if reset_close or same_close(stored.close, close):
        kept = stored.close
    else:
        kept = _earliest_fact(stored.close, close)
    new = received_now(pushed, ctx, opening=new_opening, close=new_close)
    # The standing recount is the last one that stood, in the order the server applied them
    # (pushes of a location wait for its sync lock), never the order of the requests' clocks.
    recount = next(r for r in new if r.close is not None) if stands else stored.recount
    return stored.model_copy(
        update={
            "close": kept,
            "status": ShiftStatus.open if kept is None else ShiftStatus.closed,
            "updated_at": max(stored.updated_at, pushed.updated_at),
            "received": with_received(stored.received, new),
            "recount": recount,
        }
    )


def merge_cash_movement(
    stored: CashMovement | None,
    pushed: CashMovement,
    ctx: PushContext,
    shift: Shift | None = None,
    signed: CashMovement | None = None,
    target: CashMovement | None = None,
    held: Callable[[UUID], CashMovement | None] | None = None,
) -> Merged[CashMovement]:
    """Append-only: the first version of an id wins, and so do the flags it got when it
    arrived. `signed` (#1023): `pushed` before its far-off instants were held at the edge; the
    manager's proof signs the time as the device wrote it. `shift` is the movement's shift when
    the server has it; it is how a movement of another location is recognized. `target` (#1524):
    the movement a correction points at, when the server holds it; `held` (#1760): the others
    it holds, by id, to follow a chain of corrections."""
    _same_id(stored, pushed)
    entity = PushEntity.cash_movement
    if shift is not None and shift.location_id != ctx.location_id:
        return Merged(None, _rejected(entity, pushed.id, _WRONG, _OTHER_LOCATION))
    if stored is not None:
        result = PushResult(
            entity=entity, id=stored.id, outcome=PushOutcome.unchanged, flags=stored.flags
        )
        return Merged(document=stored, result=result)
    raised = flags_of_cash_movement(pushed, ctx, target, held)
    sent_times = signed_times(acts_of_cash_movement(signed)) if signed is not None else None
    if _unproven(acts_of_cash_movement(pushed), ctx, sent_times):
        raised.add(SyncFlag.identity_unverified)
    pushed, redacted = redact_cash_movement(pushed)  # #867: no card number in its note
    if redacted:
        raised.add(SyncFlag.reference_redacted)
    flags = in_contract_order(raised)
    document = pushed.model_copy(update={"flags": flags})
    result = PushResult(entity=entity, id=pushed.id, outcome=PushOutcome.applied, flags=flags)
    return Merged(document=document, result=result)


def merge_pin_session(
    stored: PinSession | None,
    pushed: PinSession,
    ctx: PushContext,
    *,
    signed: PinSession | None = None,
) -> Merged[PinSession]:
    """Take a PIN session a device wrote. Append-only: the first version of an id is the one.
    Its proof is checked once, when it arrives: one that fails is kept, flagged, and stands
    behind nothing. `signed` (#1016): `pushed` before its far-off `started_at` was held at the
    calendar's edge; the proof is of the time as the device sent it."""
    _same_id(stored, pushed)
    entity = PushEntity.pin_session
    if pushed.device_id != ctx.device_id:
        message = "the PIN session is of another device than the one pushing it"
        return Merged(None, _rejected(entity, pushed.id, PushRejection.wrong_device, message))
    if stored is not None:
        result = PushResult(
            entity=entity, id=stored.id, outcome=PushOutcome.unchanged, flags=stored.flags
        )
        return Merged(document=stored, result=result)
    proven = ctx.proof_keys is UNCHECKED or session_is_proven(signed or pushed, ctx.proof_keys)
    flags = [] if proven else [SyncFlag.identity_unverified]
    document = pushed.model_copy(update={"flags": flags})
    result = PushResult(entity=entity, id=pushed.id, outcome=PushOutcome.applied, flags=flags)
    return Merged(document=document, result=result)
