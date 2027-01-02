"""Who did it: checking the people a pushed document names (contract section 5.7).

A device says who did each thing (`by`, `created_by`, `opened_by`) and who allowed it
(`authorized_by`). The server does not take its word. When a device pushes something the
server has not seen, the server asks two questions:

- Was that person in at this device then? There must be a PIN session of theirs, on the device
  that is pushing, that started at or before the instant of the act and not more than
  `pin_session_max` before it, and the server's own clock at the push must still be inside that
  window (#1098; a tablet cannot choose it). A PIN session is only worth something with its
  proof, which the device could make only when the PIN was typed.
- Did the person who allowed it type their PIN for this very thing? `authorization_proof`
  must be the proof of exactly that: this person, this device, this line (or payment, event,
  movement), this instant.

What fails is stored like everything else and flagged `identity_unverified`. Nothing here
refuses a sale.

Only what is new to the server is checked, and against the device that brings it: what a
device learned from the server came from another device, which answered for it when it pushed.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Iterator, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts import pin
from tamal_contracts.money import line_gross
from tamal_contracts.pos import (
    CashMovement,
    ChangeFixData,
    Discount,
    DishRefundData,
    LineVoid,
    Order,
    OrderEventKind,
    OrderLine,
    PinSession,
    Shift,
    ShiftClose,
    SyncFlag,
)
from tamal_pos_core.calendar import EARLIEST_INSTANT, LAST_INSTANT
from tamal_pos_core.cancel_cycle import event_cycle
from tamal_pos_core.change_fix import fix_data
from tamal_pos_core.change_method import change_pairs
from tamal_pos_core.dish_refund import refund_data
from tamal_pos_core.qr import QR_REFUND_REASON
from tamal_pos_core.walkout_data import walkout_seen


@dataclass(frozen=True, slots=True)
class Act:
    """One thing a person did, as the document tells it."""

    by: UUID
    at: dt.datetime
    authorized_by: UUID | None = None
    proof: str | None = None
    subject: str = ""
    """What `subject_id` is, for the authorization: `tamal_contracts.pin.authorization_message`."""
    subject_id: UUID | None = None
    price: int | None = None
    """A `line_price` authorization signs the line's price too, and a `tip` one (#858) the
    payment's tip, also here."""
    movement: CashMovement | None = None
    """A `cash_movement` authorization (#1030, #1032) signs the movement's kind, amount, shift,
    `corrects_id`, reason, expense category and note, read from here."""
    discount: Discount | None = None
    """A `line_discount` or `order_discount` authorization signs the discount's kind and value
    (#847), read from here."""
    event_kind: str | None = None
    """An `event` authorization (#1082) signs the event's kind and the order's id, read from here
    and from `order_id`."""
    order_id: UUID | None = None
    cycle: int | None = None
    """An `event` authorization (#1090) signs the event's cycle (`data.cycle`) too."""
    not_before: dt.datetime | None = None
    """#1092 (proposed): the earliest instant the act may be stamped at. An act of an order the
    server holds is not before the order was opened (less twice the clock skew tolerance): no PIN
    session of the person from before the order existed stands behind it."""
    signed_at: dt.datetime | None = None
    """#1023: the instant the device wrote when `at` was held at the calendar's edge. The proof
    signs this one; the session window is looked up with `at`."""
    refund: DishRefundData | None = None
    """#1689 (proposed): a `dish_refunded` event's authorization signs its money, dishes, drawer
    and cycle, read from here (`dish_refund.refund_data`; None: unreadable, so unproven), and its
    `reason_code`, read from `reason_code`."""
    reason_code: str | None = None
    change_fix: ChangeFixData | None = None
    """#1810 (proposed): a `change_corrected` event's authorization signs its payment, drawer,
    change given and cycle, read from here (`change_fix.fix_data`; None: unreadable, unproven)."""
    walkout: int | None = None
    """#1994 (proposed): a `walked_out` event's authorization signs its amount (`data.amount`)
    and cycle, read from here and `cycle` (`walkout.walkout_seen`; None: unreadable, unproven)."""
    close: ShiftClose | None = None
    """#175: a `shift_recount` authorization signs the recount's person, count and reason, read
    from here (`subject_id` is the shift)."""


def signed_times(acts: Iterable[Act]) -> dict[tuple[str, UUID], dt.datetime]:
    """The instants of the acts that carry an authorization, as one document tells them, by what
    they allow: a proof of the document as sent is looked up here (#1023). A thing named twice
    (a modified device repeating an id) has no entry, so no proof is moved to another act."""
    seen: dict[tuple[str, UUID], dt.datetime] = {}
    twice: set[tuple[str, UUID]] = set()
    for a in acts:
        if a.authorized_by is None or a.subject_id is None:
            continue
        key = (a.subject, a.subject_id)
        if key in seen:
            twice.add(key)
        seen[key] = a.at
    return {key: at for key, at in seen.items() if key not in twice}


def at_an_edge(instant: dt.datetime) -> bool:
    """Whether an instant is one the calendar holds a far-off instant at (`calendar.py`)."""
    return instant in (EARLIEST_INSTANT, LAST_INSTANT)


def _discount(
    discount: Discount | None, subject: str, subject_id: UUID, signed: Discount | None = None
) -> Iterator[Act]:
    """`signed`: the discount as the device sent it, when `discount` is its masked copy (#862);
    the manager's proof is for the words they saw."""
    if discount is not None:
        yield Act(
            discount.by,
            discount.at,
            discount.authorized_by,
            discount.authorization_proof,
            subject,
            subject_id,
            discount=signed or discount,
        )


def _same_fact(before: OrderLine, after: OrderLine) -> bool:
    """The very discount, on the same dish, count and charge (a note, a seat, an extra of the same
    price changed)."""
    return (
        before.discount == after.discount
        and before.menu_item_id == after.menu_item_id
        and before.qty == after.qty
        and line_gross(before) == line_gross(after)
    )


def _carried_as_it_was(
    line: OrderLine, had: Mapping[UUID, OrderLine], pushed: Mapping[UUID, OrderLine]
) -> bool:
    """TM-2117 (proposed, recommended default): a new line that keeps the very discount of the
    version it replaces (`_same_fact`) carries that fact, not a new one, so it is no new act, but
    only when the chain of such versions ends at a proven one: a line the server holds (it was
    checked when it arrived; what the server holds wins over a pushed copy of it), or a new line
    of this push whose own discount is a new act, checked here. A line that names itself, a loop
    or a chain that ends nowhere is no carry. Another dish, count or price is a new discount on a
    new line, and needs a proof for that line (contract 5.7). TM-2184: `pushed` holds the lines
    as merged when the merge is known, so a version whose own discount lost to its source's
    later one (`carry_follow`) is read with the discount it ends with, never the one it brought."""
    if line.id in had:
        return False
    seen = {line.id}
    current = line
    while True:
        named = current.replaces_line_id
        if named is not None and named in seen:
            return False  # a loop: nothing in it was proven
        before = None if named is None else had.get(named) or pushed.get(named)
        if (
            before is None
            or not _same_fact(before, current)
            # Contract 5.3 rule 2: only a dish nobody sent or voided is changed this way.
            or before.sent_at is not None
            or before.void is not None
        ):
            # `current` carries nothing, so its own discount is a new act, checked.
            return current is not line
        if before.id in had:
            # The held version must still be the one that counts (or be replaced by this very
            # line): a newer version may have dropped the discount, and naming the old one
            # again does not bring it back.
            return before.superseded_by in (None, current.id)
        seen.add(before.id)
        current = before


def void_act(line_id: UUID, void: LineVoid) -> Act:
    """Voiding a line: its `by`, and the proof of its `authorized_by` for that line then."""
    return Act(void.by, void.at, void.authorized_by, void.authorization_proof, "void", line_id)


def lost_line_discounts(pushed: Order, merged: Order) -> frozenset[UUID]:
    """TM-2184: the lines whose pushed discount the merge did not keep: a stale copy that lost
    to the server's later clock, or a carried one that lost to its source's later change
    (`carry_follow`). Of an id pushed twice, its first copy, the one the merge keeps. Worked out
    once, on the document as held (far-off instants at the calendar's edge, #1023), like
    `merged`."""
    kept = {line.id: line for line in merged.lines}
    first: dict[UUID, OrderLine] = {}
    for line in pushed.lines:
        first.setdefault(line.id, line)
    return frozenset(
        line_id
        for line_id, line in first.items()
        if line.discount is not None and line_id in kept and kept[line_id].discount != line.discount
    )


def new_acts_of_order(
    stored: Order | None,
    pushed: Order,
    *,
    typed: Order | None = None,
    merged: Order | None = None,
    lost: frozenset[UUID] = frozenset(),
) -> list[Act]:
    """What the pushed order says people did that the server did not have. `typed` (#931):
    `pushed` before its free texts were masked (#862). What is new is chosen on the masked
    `pushed`, against the masked `stored`; a discount's proof is checked against the words as
    sent, so a discount with a masked note is no new act on every push. TM-2184: `merged` is the
    order the merge made, whose lines a carry is read from, and `lost` the lines whose pushed
    discount it did not keep (`lost_line_discounts`), which are no act."""
    sent = typed or pushed
    # Masking keeps the lines in order and count; paired by place, not id, since a modified
    # device may repeat an id and the merge keeps the first.
    sent_lines = sent.lines if len(sent.lines) == len(pushed.lines) else pushed.lines
    acts: list[Act] = []
    if stored is None:
        acts.append(Act(pushed.opened_by, pushed.opened_at))
    if pushed.discount is not None and (stored is None or stored.discount != pushed.discount):
        acts += _discount(pushed.discount, "order_discount", pushed.id, sent.discount)

    had_lines = {line.id: line for line in stored.lines} if stored is not None else {}
    # The first copy of an id, the one the merge keeps (`merge._first_by_id`).
    pushed_lines: dict[UUID, OrderLine] = {}
    for line in pushed.lines:
        pushed_lines.setdefault(line.id, line)
    # TM-2184: the lines as the merge left them, when it is known.
    kept = {line.id: line for line in merged.lines} if merged is not None else {}
    read_as = kept or pushed_lines
    for line, written in zip(pushed.lines, sent_lines, strict=True):
        had = had_lines.get(line.id)
        if had is None:
            acts.append(Act(line.created_by, line.created_at))
            if line.price_approval is not None:
                # #750 (proposed): the manager's PIN for this line's price, typed at `at`.
                approval = line.price_approval
                acts.append(
                    Act(
                        line.created_by,
                        approval.at,
                        approval.authorized_by,
                        approval.authorization_proof,
                        "line_price",
                        line.id,
                        line.price,
                    )
                )
        # A void that would replace a held one is asked for in `held_voids` (#620).
        if line.void is not None and (had is None or had.void is None):
            acts.append(void_act(line.id, line.void))
        if (
            line.discount is not None
            and (had is None or had.discount != line.discount)
            # TM-2184: a discount the merge did not keep (a stale copy that lost to a later clock,
            # a carried one that lost to its source's later change) is no act.
            and line.id not in lost
            and not _carried_as_it_was(line, had_lines, read_as)  # TM-2117
        ):
            acts += _discount(line.discount, "line_discount", line.id, written.discount)

    had_payments = {p.id: p for p in stored.payments} if stored is not None else {}
    # #1829 (proposed): the new payment of a whole "Cambiar forma de pago" is dated the payment
    # it replaces (the guest paid then), but was taken when the reversal was: its person's PIN
    # session is looked up at the reversal's `at`, which the reversal's own act checks too. Only
    # the one payment each whole change pairs (`change_pairs`), at the earliest of the reversal
    # the server holds and the pushed one (the one the merge keeps). A half pushed alone pairs
    # nothing here, so its payment is looked up at its own `created_at`: stricter, never looser
    held_reversals = (
        {p.id: p.reversal for p in stored.payments if p.reversal is not None}
        if stored is not None
        else {}
    )
    taken_at: dict[UUID, dt.datetime] = {}
    # TODO: #1853 pair on the merged set-once fields (the stored payment when held), as the merge
    for new_id, old in change_pairs(pushed).items():
        # the merge keeps the earliest reversal (set once): the one that stands
        times = [r.at for r in (held_reversals.get(old.id), old.reversal) if r is not None]
        if times:
            taken_at[new_id] = min(times)
    for payment in pushed.payments:
        before = had_payments.get(payment.id)
        when = taken_at.get(payment.id, payment.created_at)
        if before is None and payment.tip_approval is not None:
            # #858 (proposed): the manager's PIN for this payment's big tip, typed when the
            # payment was taken and signing the tip (at the payment's `created_at`).
            tipped = payment.tip_approval
            acts.append(
                Act(
                    payment.created_by,
                    when,
                    tipped.authorized_by,
                    tipped.authorization_proof,
                    "tip",
                    payment.id,
                    payment.tip,
                    signed_at=None if when == payment.created_at else payment.created_at,
                )
            )
        elif before is None:
            acts.append(Act(payment.created_by, when))
        if payment.reversal is not None and (before is None or before.reversal is None):
            back = payment.reversal
            # #879: a manager's refund of a QR payment is signed with its own subject, so no
            # reversal proof a device holds passes for one (contract section 5.10).
            subject = "qr_refund" if back.reason_code == QR_REFUND_REASON else "reversal"
            acts.append(
                Act(
                    back.by,
                    back.at,
                    back.authorized_by,
                    back.authorization_proof,
                    subject,
                    payment.id,
                )
            )

    had_events = {event.id for event in stored.events} if stored is not None else set()
    for event in pushed.events:
        if event.id not in had_events:
            acts.append(
                Act(
                    event.by,
                    event.at,
                    event.authorized_by,
                    event.authorization_proof,
                    "event",
                    event.id,
                    event_kind=event.kind.value,
                    order_id=pushed.id,
                    cycle=event_cycle(event),
                    refund=refund_data(event),
                    change_fix=fix_data(event),
                    walkout=walkout_seen(event),
                    reason_code=event.reason_code,
                )
            )
    return acts


def removed_without_a_trail(stored: Order | None, merged: Order) -> bool:
    """#920 (proposed): a discount the server held is gone from the merged order and no
    `discount_removed` event (of that line, or of the order when it is the order's) dated at
    the removal's own clock (`changed_at.discount`) tells who took it off. The tablet adds the
    event with every removal (#847), so only a modified one, or an older version, leaves it out.
    Read from the merged document: an event that arrived in an earlier push, or in this one,
    counts, whatever the order of arrival.
    A device that never saw the discount does not remove it (the later clock wins in the merge,
    so the discount stays and this is false)."""
    if stored is None:
        return False
    now = {line.id: line for line in merged.lines}
    gone: list[tuple[UUID | None, dt.datetime | None]] = []
    if stored.discount is not None and merged.discount is None:
        gone.append((None, merged.changed_at.discount))
    for line in stored.lines:
        kept = now.get(line.id)
        if line.discount is not None and kept is not None and kept.discount is None:
            gone.append((line.id, kept.changed_at.discount))
    # #931: the event is the removal's own, so its `at` is the clock the removal took
    # (`changed_at.discount`); one dated otherwise, earlier or later, is no trail of this one.
    # TM-2184: a carried discount that followed its source's removal (`carry_follow`) has the
    # source's clock, so the trail of a line it comes from is its trail too.
    return any(
        removed_at is None
        or not any(
            event.kind is OrderEventKind.discount_removed
            and event.data.get("line_id") in _trail_ids(line_id, now)
            and event.at == removed_at
            for event in merged.events
        )
        for line_id, removed_at in gone
    )


def _trail_ids(line_id: UUID | None, lines: Mapping[UUID, OrderLine]) -> set[str | None]:
    """The ids whose `discount_removed` is the trail of `line_id`'s removal: its own, and those of
    the lines it comes from (`replaces_line_id`), up to a loop or a line the order lacks."""
    if line_id is None:
        return {None}
    ids: set[str | None] = set()
    current: UUID | None = line_id
    while current is not None and str(current) not in ids:
        ids.add(str(current))
        line = lines.get(current)
        current = None if line is None else line.replaces_line_id
    return ids


def new_acts_of_shift(stored: Shift | None, pushed: Shift) -> list[Act]:
    acts = [] if stored is not None else [Act(pushed.opened_by, pushed.opened_at)]
    if pushed.close is not None and (stored is None or stored.close is None):
        acts.append(Act(pushed.close.by, pushed.close.at))
    return acts


def recount_act(shift_id: UUID, close: ShiftClose, typed: ShiftClose | None = None) -> Act:
    """A later close of a closed shift: its person, and the proof of the manager who allowed it
    (#175). `typed`: the close as the device sent it, when `close` is its masked copy (#912);
    the manager's proof is for the words they saw."""
    signed = typed if typed is not None and typed.at == close.at else close
    return Act(
        close.by,
        close.at,
        close.authorized_by,
        close.authorization_proof,
        pin.RECOUNT_SUBJECT,
        shift_id,
        close=signed,
    )


def acts_of_cash_movement(movement: CashMovement) -> list[Act]:
    return [
        Act(
            movement.created_by,
            movement.created_at,
            movement.authorized_by,
            movement.authorization_proof,
            "cash_movement",
            movement.id,
            movement=movement,
        )
    ]


def session_is_proven(session: PinSession, proof_keys: Mapping[UUID, bytes]) -> bool:
    """The proof of a PIN session is the one only that person's PIN could make on its device."""
    key = proof_keys.get(session.staff_id)
    if key is None:
        return False
    message = pin.session_message(
        session.id, session.staff_id, session.device_id, session.started_at
    )
    return pin.verify(key, message, session.proof)


def proven_sessions(
    sessions: Iterable[PinSession],
    proof_keys: Mapping[UUID, bytes] | None,
    signed: Mapping[UUID, PinSession] | None = None,
) -> list[PinSession]:
    """The sessions that may stand behind work: not flagged, and, when the server checks PIN
    proofs (`proof_keys` not None), whose proof checks with the pushing device's keys of now.
    A session the server stored under an earlier pairing of the device was proven with a
    verifier key that is gone, so it stands behind nothing that arrives after the device was
    paired again (contract 5.8), however close its hours.

    `signed` (#1016): sessions this push brings whose far-off `started_at` was held at the
    calendar's edge before storing, as the device sent them: the proof signs that time."""
    signed = signed or {}

    def as_signed(s: PinSession) -> PinSession:
        sent = signed.get(s.id)
        same = sent is not None and (sent.staff_id, sent.device_id) == (s.staff_id, s.device_id)
        return sent if sent is not None and same else s

    return [
        s
        for s in sessions
        if SyncFlag.identity_unverified not in s.flags
        and (proof_keys is None or session_is_proven(as_signed(s), proof_keys))
    ]


def all_proven(
    acts: Iterable[Act],
    *,
    device_id: UUID,
    sessions: Collection[PinSession],
    proof_keys: Mapping[UUID, bytes],
    session_max: dt.timedelta,
    received_at: dt.datetime | None = None,
    arrival_slack: dt.timedelta = dt.timedelta(0),
) -> bool:
    """Every act has a PIN session of its person behind it on this device, and every
    authorization its own proof.

    #1098 (proposed): `received_at` is the server's clock at the push, the one instant a tablet
    cannot choose. A session stands behind new work only while the server's clock is still in
    its window (`started_at + session_max`, plus `arrival_slack`): an act stamped inside an old
    session but arriving after it ended is held. None: not asked."""
    for act in acts:
        # No edge exemption: a session held at the calendar's edge is as easy to forge as any
        # other, so a reset clock's act before the order opened is a (rare) false flag.
        if act.not_before is not None and act.at < act.not_before:
            return False
        in_session = any(
            session.staff_id == act.by
            and session.device_id == device_id
            and session.started_at <= act.at <= session.started_at + session_max
            and (
                received_at is None
                or received_at <= session.started_at + session_max + arrival_slack
            )
            for session in sessions
        )
        if not in_session:
            return False
        if act.authorized_by is None:
            continue
        key = proof_keys.get(act.authorized_by)
        if key is None or act.subject_id is None:
            return False
        signed_at = act.signed_at or act.at
        if act.subject in pin.DISCOUNT_SUBJECTS:
            if act.discount is None:
                return False
            message = pin.discount_authorization_message(
                act.authorized_by,
                device_id,
                act.subject,
                act.subject_id,
                signed_at,
                act.discount.kind.value,
                percent=act.discount.percent,
                amount=act.discount.amount,
                qty=act.discount.qty,  # #1744: a courtesy on some units signs how many
                cap=act.discount.cap,  # TM-2111: a whole-bill percent signs its cap in centavos
                # TM-2277: and the group of lines it covers, when it covers one
                scope=None if act.discount.scope is None else act.discount.scope.value,
                reason_code=act.discount.reason_code,
                note=act.discount.note,
            )
        elif act.subject == "cash_movement":
            # #1030, #1032: only the v2 message, which signs the whole movement. An old proof (a
            # tablet not yet updated) does not check: the movement is kept, held, never refused.
            moved = act.movement
            if moved is None:
                return False
            message = pin.cash_movement_authorization_message(
                act.authorized_by,
                device_id,
                act.subject_id,
                signed_at,
                moved.kind.value,
                moved.amount,
                shift_id=moved.shift_id,
                created_by=moved.created_by,
                reason_code=moved.reason_code,
                corrects_id=moved.corrects_id,
                expense_category_id=moved.expense_category_id,
                note=moved.note,
                # #1487: a receipt of a closed shift's cash signs the waiter and that shift too
                from_staff_id=moved.from_staff_id,
                from_shift_id=moved.from_shift_id,
            )
        elif act.subject == "event" and act.event_kind == OrderEventKind.dish_refunded.value:
            # #1689 (proposed): only the message that signs the refund's money, dishes, drawer,
            # cycle and reason. A v3 event proof (an older tablet), or data the contract does
            # not read, does not check: the refund is kept, marked, never refused.
            refund = act.refund
            if refund is None or act.order_id is None:
                return False
            try:
                message = pin.dish_refund_authorization_message(
                    act.authorized_by,
                    device_id,
                    act.subject_id,
                    signed_at,
                    order_id=act.order_id,
                    cycle=refund.cycle,
                    payment_id=refund.payment_id,
                    shift_id=refund.shift_id,
                    items=[(item.line_id, item.qty) for item in refund.items],
                    amount=refund.amount,
                    tip=refund.tip,
                    reason_code=act.reason_code,
                    # #1851: a part of a whole-bill refund signs its id too
                    whole_bill_id=refund.whole_bill_id,
                )
            except ValueError:
                return False
        elif act.subject == "event" and act.event_kind == OrderEventKind.change_corrected.value:
            # #1810 (proposed): only the message that signs the change given, the payment, the
            # drawer and the cycle; the v3 event message, or data that does not read, does not
            # check: kept, marked, never refused
            fix = act.change_fix
            if fix is None or act.order_id is None:
                return False
            try:
                message = pin.change_fix_authorization_message(
                    act.authorized_by,
                    device_id,
                    act.subject_id,
                    signed_at,
                    order_id=act.order_id,
                    cycle=fix.cycle,
                    payment_id=fix.payment_id,
                    shift_id=fix.shift_id,
                    change_given=fix.change_given,
                )
            except ValueError:
                return False
        elif act.subject == "event" and act.event_kind == OrderEventKind.walked_out.value:
            # #1994 (proposed): only the message that signs the walkout's amount and cycle; the
            # v3 event message, or data that does not read, does not check: kept, marked, never
            # refused, and a marked walkout counts for nothing
            if act.walkout is None or act.order_id is None or act.cycle is None:
                return False
            try:
                message = pin.walkout_authorization_message(
                    act.authorized_by,
                    device_id,
                    act.subject_id,
                    signed_at,
                    order_id=act.order_id,
                    cycle=act.cycle,
                    amount=act.walkout,
                )
            except ValueError:
                return False
        elif act.subject == pin.RECOUNT_SUBJECT:
            # #175: only the message that signs this recount's person, count and reason
            if act.close is None:
                return False
            message = pin.recount_authorization_message(
                act.authorized_by,
                device_id,
                act.subject_id,
                signed_at,
                by=act.close.by,
                counted_cash=act.close.counted_cash,
                reason=act.close.recount_reason or "",
            )
        elif act.subject == "event":
            # #1082, #1090: only the message that signs the event's kind, its order and its
            # cycle. An old proof, or an event with no cycle (a tablet not yet updated), does
            # not check: the event is kept, held, never refused.
            if act.event_kind is None or act.order_id is None or act.cycle is None:
                return False
            message = pin.event_authorization_message(
                act.authorized_by,
                device_id,
                act.subject_id,
                signed_at,
                act.event_kind,
                act.order_id,
                act.cycle,
            )
        elif act.subject in ("line_price", "tip"):
            if act.price is None:
                return False
            sign = (
                pin.tip_authorization_message
                if act.subject == "tip"
                else pin.price_authorization_message
            )
            message = sign(act.authorized_by, device_id, act.subject_id, signed_at, act.price)
        else:
            message = pin.authorization_message(
                act.authorized_by, device_id, act.subject, act.subject_id, signed_at
            )
        if not pin.verify(key, message, act.proof):
            return False
    return True
