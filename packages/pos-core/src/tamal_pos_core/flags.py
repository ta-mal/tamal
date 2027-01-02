"""The flags a push can raise (docs/tamal/03-api-contract.md section 5).

A flag never blocks anything: the document is stored either way and a manager looks at it.
There are two kinds, and a flag is always of one kind:

- A flag that records something that happened (`STICKY`): the device's amounts were wrong,
  its clock was off, a payment arrived late. It stays on the document.
- A flag that describes the document as the server stores it after the merge: an unknown
  item, a missing permission, a conflict. It is worked out again on every push, so it goes
  away when the document is right again, and it does not depend on who arrived first.
  One exception: `sync_conflict` on a shift stays until a person clears it (`merge.merge_shift`,
  `shift_values`, #293): sending the kept value again does not settle which one is right.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from uuid import UUID

from tamal_contracts.money import is_big_tip, line_gross
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    LineVoid,
    Order,
    OrderEventKind,
    OrderLine,
    OrderStatus,
    Payment,
    Shift,
    SyncFlag,
)
from tamal_pos_core.active_check import moved_onto_paid
from tamal_pos_core.auto_join import NO_AUTO_JOIN, AutoJoin
from tamal_pos_core.cancel_cycle import came_to_nothing
from tamal_pos_core.change_fix import marked_fixes
from tamal_pos_core.change_method import CHANGE_METHOD_REASON, change_pairs, changed_payments
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE, PushContext
from tamal_pos_core.correction_chain import Held, corrects_a_payout
from tamal_pos_core.discount_cap import grew_past_its_pin
from tamal_pos_core.dish_refund import refunds_off, unknown_refund_shift
from tamal_pos_core.event_proofs import MANAGER_EVENTS
from tamal_pos_core.hand_overs import hand_over_unverified
from tamal_pos_core.joined_discount import joins_under_discount
from tamal_pos_core.joined_table import on_joined_table
from tamal_pos_core.left_cash import left_by_close
from tamal_pos_core.line_hold import on_closed_bill
from tamal_pos_core.release import released_over_a_line
from tamal_pos_core.replaced import families_with_two_standing
from tamal_pos_core.table_cash import is_cross_receipt, is_left_receipt
from tamal_pos_core.tip_payout import paid_twice, payout_flags
from tamal_pos_core.undo_charge import undo_charge_of
from tamal_pos_core.voided_qty import free_changes
from tamal_pos_core.walkout import standing_walkout, walkout_differs
from tamal_pos_core.zero_close import missed_by_zero_close, zero_closers

Staff = Mapping[UUID, Collection[Permission]]

STICKY = frozenset(
    {
        SyncFlag.totals_mismatch,
        SyncFlag.business_date_adjusted,
        SyncFlag.shift_closed,
        SyncFlag.clock_skew,
        SyncFlag.identity_unverified,
        # Raised by whoever stores the documents, which can see the other orders of the day.
        SyncFlag.duplicate_folio,
        # A line was rung off the menu price when it arrived (#310, `prices`). Kept, so a later
        # change of the menu (a price, the open-price mark) never clears a hold nobody reviewed.
        SyncFlag.price_changed,
        # A device made a QR fact (#903, `qr.made_by_a_device`): the server cannot tell later
        # whose it was, so the mark is the record. The hold (`permission_missing`) rides on it.
        SyncFlag.device_qr_fact,
        # A payment's reference held a card number or a CLABE, masked when it arrived (#862).
        SyncFlag.reference_redacted,
        # #1474: a payment marked at the table was stored as plain drawer cash when it arrived.
        SyncFlag.table_cash_cleared,
        # #1496: a receipt of a closed shift's cash arrived after another of the same cash.
        # #1511: or a receipt covering a payment another stored receipt covers.
        SyncFlag.duplicate_hand_in,
        # #1591: a card-tip payout that did not match the tips it names, when it arrived.
        SyncFlag.tip_not_theirs,
        SyncFlag.tip_amount_mismatch,
        SyncFlag.tip_paid_self,
        # #1626: a line reached the kitchen while its dish was agotado, as the server learned it.
        SyncFlag.sold_out_sent,
    }
)


# #1597 (proposed): "Rehacer" sends a dish to the kitchen again, a waiter's act like sending.
# #1693 (proposed): a move of the order to a table (a bar tab seated, or "Deshacer" of it)
# needs `pos.sell` as on the tablet (#170 rule 5), with no PIN.
# #1649 (proposed): so does "Mandar ya" on a take-out held for later (`kitchen_fired`).
# #1775 (proposed): and "Alergia en la mesa" (`table_allergy`); one without it still counts.
# #1817 (approved by ERMO 2026-12-27): and "Entregar" on a take-out paid before pickup.
SELLING_EVENTS = frozenset(
    {
        OrderEventKind.sent,
        OrderEventKind.split_changed,
        OrderEventKind.line_remade,
        OrderEventKind.table_changed,
        OrderEventKind.kitchen_fired,
        OrderEventKind.table_allergy,
        OrderEventKind.picked_up,
        # #1994 (proposed): "Se fue sin pagar", whose manager is checked below
        OrderEventKind.walked_out,
    }
)

# The Cocina screen's acts, whose person needs `pos.kitchen`: "Listo" (TM-1441), "Revisado" on an
# allergy (#1547), "Volver a cocina" (#1658, proposed) and "Pasar a…" (#1811, proposed).
KITCHEN_EVENTS = frozenset(
    {
        OrderEventKind.kitchen_ready,
        OrderEventKind.allergy_checked,
        OrderEventKind.kitchen_recalled,
        OrderEventKind.kitchen_moved,
    }
)


def moved_elsewhere(order: Order, station_ids: Collection[UUID]) -> bool:
    """#1811: some "Pasar a…" (`kitchen_moved`) names a destination that is not one of the
    location's stations (archived ones count, `PushContext.station_ids`), in its canonical
    spelling: the dish would go to a screen nobody here has. Stored as sent; a person looks
    (`sync_conflict`)."""
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_moved:
            continue
        raw = event.data.get("to_station_id")
        if not any(isinstance(raw, str) and raw == str(one) for one in station_ids):
            return True
    return False


def in_contract_order(flags: Iterable[SyncFlag]) -> list[SyncFlag]:
    """No duplicates, in the order the contract declares them: stable for answers and tests."""
    found = set(flags)
    return [flag for flag in SyncFlag if flag in found]


def _known(ids: Iterable[UUID | None], staff: Staff) -> bool:
    return all(one is None or one in staff for one in ids)


def _allowed(staff: Staff, permission: Permission, by: UUID, authorized_by: UUID | None) -> bool:
    """The person who did it may do it, or the person who authorized it may."""
    return any(who is not None and permission in staff.get(who, ()) for who in (by, authorized_by))


def may_void(staff: Staff | None, line: OrderLine, void: LineVoid) -> bool:
    """`void` of `line` needs no permission that its `by` and `authorized_by` both lack: a sent
    line's void needs `pos.void` (`permission_missing`). True when nobody's permissions are
    known (`staff` None), as `permission_missing` is not raised then either."""
    if staff is None or line.sent_at is None:
        return True
    return _allowed(staff, Permission.pos_void, void.by, void.authorized_by)


def tip_allowed(staff: Staff, payment: Payment) -> bool:
    """The person who took the payment may discount, or the person who approved its tip may."""
    approver = payment.tip_approval.authorized_by if payment.tip_approval else None
    return _allowed(staff, Permission.pos_discount, payment.created_by, approver)


def big_tip_checks(order: Order, staff: Staff) -> set[UUID]:
    """#858 (proposed, #888): the checks whose live tips that nobody allowed (neither the taker
    nor the approver holds `pos.discount`) are more than `BIG_TIP_PCT` percent of the check's
    total. Tips someone allowed do not count, so a big tip cannot be split into small ones.
    This reads sets, not an order of payments: no clock, list order or arrival order changes
    it (it is the most favourable order of the payments, the allowed ones last).
    The total is the higher of the check's total now and what its live payments applied to it.
    For a check paid in full that is the total when it was paid (a void or a new split after
    the payment shrinks the check, but a tip fine when taken stays fine; the overpayment is
    `sync_conflict`'s). A check paid only in part has no such floor."""
    # TODO: #888 still open: the total of a check paid only in part that then shrinks (needs the
    # total on the payment), a per-line verified mark for tip approvals (`identity_unverified`
    # is order-wide) and a per-location limit (the 30 % is a contract constant).
    totals = {check.id: check.totals.total for check in order.checks}
    unallowed: dict[UUID, int] = {}
    paid: dict[UUID, int] = {}
    for payment in order.payments:
        if payment.reversal is not None:
            continue
        paid[payment.check_id] = paid.get(payment.check_id, 0) + payment.amount
        if payment.tip and not tip_allowed(staff, payment):
            unallowed[payment.check_id] = unallowed.get(payment.check_id, 0) + payment.tip
    return {
        check_id
        for check_id, tips in unallowed.items()
        if is_big_tip(tips, max(totals.get(check_id, order.totals.total), paid[check_id]))
    }


def order_staff(order: Order) -> list[UUID | None]:
    """Every person the order names: who opened, served, sold, discounted, voided, took or
    reversed a payment, or did an event, and who authorized any of it. `unknown_staff` and
    `permission_missing` read this list, and every act the PIN check reads is in it
    (tests/test_order_staff.py), so it is also who "took part" in a held order (#312)."""
    ids: list[UUID | None] = [order.opened_by, order.assigned_to]
    if order.discount is not None:
        ids += [order.discount.by, order.discount.authorized_by]
    for line in order.lines:
        ids.append(line.created_by)
        if line.price_approval is not None:
            ids.append(line.price_approval.authorized_by)
        for fact in (line.void, line.discount):
            if fact is not None:
                ids += [fact.by, fact.authorized_by]
    for payment in order.payments:
        ids.append(payment.created_by)
        if payment.tip_approval is not None:
            ids.append(payment.tip_approval.authorized_by)
        if payment.reversal is not None:
            ids += [payment.reversal.by, payment.reversal.authorized_by]
    for event in order.events:
        ids += [event.by, event.authorized_by]
    return ids


def _order_has_permissions(
    order: Order,
    staff: Staff,
    auto: AutoJoin = NO_AUTO_JOIN,
    unvouched: frozenset[UUID] = frozenset(),
) -> bool:
    """What `pos.void`, `pos.discount`, `pos.reopen`, `pos.pay` and `pos.sell` cover in the
    permission table. A payment has no authorizer: the person who took it needs `pos.pay`. A
    table merge's voids need `pos.void` too (#626, proposed: `merge_voids`)."""
    needs: list[tuple[Permission, UUID, UUID | None]] = []
    needs += [(Permission.pos_pay, payment.created_by, None) for payment in order.payments]
    # #1854 (proposed): "Cerrar cuenta · $0.00" closes with no payment; its person needs
    # `pos.pay`, as a payment's would (a waiter where waiters collect holds it, #1250).
    needs += [(Permission.pos_pay, who, None) for who in zero_closers(order) if who in staff]
    # A big tip (#858, proposed) is allowed like a discount: by a person who may discount or by
    # a manager's PIN. A small one needs nobody else.
    if big_tip_checks(order, staff):
        return False
    # #1810 (proposed, "corregir-cambio"): a change correction the server marked as it arrived
    # (neither the payment's cashier in its open shift nor a manager's PIN), counted nowhere
    if marked_fixes(order):
        return False
    # Selling has no authorizer either: whoever added a line, sent to the kitchen or changed the
    # split needs `pos.sell` (#838). A modified or old tablet may still push it.
    # A person the server does not know is `unknown_staff`'s business, not raised twice.
    sellers = [line.created_by for line in order.lines]
    sellers += [event.by for event in order.events if event.kind in SELLING_EVENTS]
    # The person an order is assigned to (a hand-over, TM-850) sells too.
    sellers.append(order.assigned_to)
    needs += [(Permission.pos_sell, who, None) for who in sellers if who in staff]
    # "Listo" on a Cocina ticket (TM-1441), its "Revisado" on an allergy (#1547) and its "Volver a
    # cocina" (#1658): its person needs `pos.kitchen`, no authorizer.
    needs += [
        (Permission.pos_kitchen, event.by, None)
        for event in order.events
        if event.kind in KITCHEN_EVENTS and event.by in staff
    ]
    # A manager's vouch for a marked event (#1580), and a dish refunded on a closed bill (#1679,
    # proposed): its authorizer needs `pos.void`, always. #1994 (proposed): so does a walkout.
    for event in order.events:
        if event.kind in MANAGER_EVENTS:
            if event.authorized_by is None:
                return False
            needs.append((Permission.pos_void, event.authorized_by, None))
    # "Lista para servir" tapped on the floor (#1543): a waiter's act, `pos.sell`, no authorizer.
    needs += [
        (Permission.pos_sell, event.by, None)
        for event in order.events
        if event.kind is OrderEventKind.served and event.by in staff
    ]
    if order.discount is not None:
        needs.append((Permission.pos_discount, order.discount.by, order.discount.authorized_by))
        # TM-2111 (proposed): a PIN-backed percent with no cap (an older tablet) that grew past
        # what the manager saw is held; a capped one never grows past its cap.
        if grew_past_its_pin(order, staff):
            return False
    # #2001 (proposed): a join into a bill with a discount on all of it gives that discount to the
    # dishes that come in: its person, or the manager whose PIN signs its `merged_in`, may discount.
    needs += [(Permission.pos_discount, by, auth) for by, auth in joins_under_discount(order)]
    # #1831 (proposed, "cambiar-extras"): a change of extras that keeps or raises the price.
    free = free_changes(order.lines)
    for line in order.lines:
        if line.discount is not None:
            needs.append((Permission.pos_discount, line.discount.by, line.discount.authorized_by))
        # Taking back a line the kitchen never received is not a void that needs a manager.
        # An automatic join's void of a dish that stands on the other bill needs none either
        # (#1271, `auto_join`), nor a change of extras that does not lower the price (#1831).
        if (
            line.void is not None
            and line.sent_at is not None
            and line.id not in auto.lines
            and line.id not in free
        ):
            needs.append((Permission.pos_void, line.void.by, line.void.authorized_by))
    # A charger's undo of their own cash or card payment, seconds old, needs no manager (#1287,
    # #1610).
    # Not one the server received too long after the payment (#1334, `unvouched`): the dates
    # that bound it are the tablet's word.
    undo = undo_charge_of(order, unvouched)
    for payment in order.payments:
        if payment.reversal is not None and payment.id not in undo.payments:
            reversal = payment.reversal
            if reversal.reason_code == CHANGE_METHOD_REASON:
                # #1829 (proposed): "Cambiar forma de pago" is allowed by a manager's PIN,
                # always: its authorizer needs `pos.void`, and the person signed in `pos.pay`
                if reversal.authorized_by is None:
                    return False
                needs.append((Permission.pos_void, reversal.authorized_by, None))
                needs.append((Permission.pos_pay, reversal.by, None))
            else:
                needs.append((Permission.pos_void, reversal.by, reversal.authorized_by))
    # Cancelling an order nothing came of takes nothing back: no station received a line of
    # it (nor a `sent` event, #1090) and nobody paid. Like taking back an unsent line, it needs
    # nobody's permission.
    nothing = came_to_nothing(order)
    for event in order.events:
        if event.kind is OrderEventKind.cancelled:
            if not nothing and event.id not in auto.events:
                needs.append((Permission.pos_void, event.by, event.authorized_by))
        elif event.kind is OrderEventKind.reopened and event.id not in undo.events:
            needs.append((Permission.pos_reopen, event.by, event.authorized_by))
    # A reopening with no `reopened` event has nobody to check for `pos.reopen` (#837). More
    # events than the count is fine: two devices reopening one check merge to one count.
    reopenings = sum(1 for event in order.events if event.kind is OrderEventKind.reopened)
    if order.reopen_count > reopenings:
        return False
    return all(_allowed(staff, permission, by, auth) for permission, by, auth in needs)


def reopened_with_no_new_event(stored: Order | None, merged: Order) -> bool:
    """This push raised `reopen_count` by more than the `reopened` events it brought that the
    server did not have: some new reopening names nobody (#837). Compared with what is stored,
    because events of an earlier merged reopening (two devices, one count) must not pay for a
    later one, nor one new event for a jump of several."""
    before = stored.reopen_count if stored is not None else 0
    if merged.reopen_count <= before:
        return False
    known = {e.id for e in stored.events} if stored is not None else set()
    new = sum(1 for e in merged.events if e.kind is OrderEventKind.reopened and e.id not in known)
    return merged.reopen_count - before > new


def reversed_while_closed(order: Order) -> bool:
    """A payment was reversed at an instant when the merged order stood closed: its latest
    `closed` event (or `closed_at`) up to then is later than its latest `reopened` event. The
    tablet asks for a reopening first, but the server does not trust that (#831). Reads the
    merged document, so a reopening that came in the same push, or earlier, counts, whichever
    order the devices arrived in. Facts are never removed, so once true this stays true: a
    person's clearance (section 5.9) lifts the hold only until the order's next flagged change,
    a named exception in contract 5.2.
    A clock behind another tablet's can stamp a reversal before the reopening (no tolerance).
    #1829 (proposed): a whole "Cambiar forma de pago" (`change_method.changed_payments`) changes
    how a closed bill was paid, not what it was paid: its reversal is not read here."""
    closes = [e.at for e in order.events if e.kind is OrderEventKind.closed]
    if order.closed_at is not None:
        closes.append(order.closed_at)
    # A `reopen_count` raised with no `reopened` event is not read here; it raises
    # `permission_missing` on its own (#837).
    opens = [e.at for e in order.events if e.kind is OrderEventKind.reopened]
    changed = changed_payments(order)
    for payment in order.payments:
        if payment.reversal is None or payment.id in changed:
            continue
        when = payment.reversal.at
        closed_before = [c for c in closes if c <= when]
        opened_before = [o for o in opens if o <= when]
        if closed_before and (not opened_before or max(closed_before) > max(opened_before)):
            return True
    return False


def open_after_closing(
    order: Order, tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE
) -> bool:
    """#848: the order is stored open, but its latest `closed` event (or `closed_at`) is later
    than its latest `reopened` event by more than `tolerance`: it stands closed in its own
    history and nobody reopened it. A reopening stamped a little before the close (the closing
    tablet's clock runs fast) still counts, since a valid reopening must not be held for good.
    Reads the merged document, so any order of arrival ends the same."""
    if order.status is not OrderStatus.open:
        return False
    closes = [e.at for e in order.events if e.kind is OrderEventKind.closed]
    if order.closed_at is not None:
        closes.append(order.closed_at)
    if not closes:
        return False
    opens = [e.at for e in order.events if e.kind is OrderEventKind.reopened]
    if order.reopen_count > len(opens):
        return False  # a reopening with no event is `permission_missing`'s own case (#837)
    return not opens or max(closes) - max(opens) > tolerance


def needs_a_person(order: Order, tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE) -> bool:
    """The merge kept everything, and what it kept does not fit together. Each device may have
    been right about what it knew."""
    return (
        # paid more than it owes: two devices charged the same check, or a line was voided
        # after it was paid
        any(check.totals.due < 0 for check in order.checks)
        # each tablet kept its tip under the cap (all the tips of a check at most its total),
        # but paying offline together they went over it (#713)
        or any(check.totals.tip > check.totals.total for check in order.checks)
        # "closed" means fully paid, but a line the closing device never saw is still owed
        # (#1994, proposed: a walkout a manager allowed closes it owing, as long as what it owes
        # is what the walkout saw)
        or (
            order.status is OrderStatus.closed
            and order.totals.due != 0
            and (standing_walkout(order) is None or walkout_differs(order))
        )
        # one device cancelled what another one charged
        or (order.status is OrderStatus.cancelled and order.totals.paid > 0)
        # a line or a payment sits on a check that the split no longer has
        or any(not check.in_split for check in order.checks)
        # two devices each replaced the same line and each sent theirs: the kitchen has both
        or families_with_two_standing(order.lines)
        # a payment was reversed while the order stood closed (#831): stored, never refused
        or reversed_while_closed(order)
        # stored open with a close nobody reopened (#848)
        or open_after_closing(order, tolerance)
        # #1679 (proposed): a dish refund that gave back more than was left, or another amount
        or refunds_off(order)
        # #1737 (proposed): a dish moved onto a check after that check was charged (two tablets
        # crossed), so the check owes a dish its guests may never pay
        # TODO: #1748 a dish added offline onto a check another tablet charged meanwhile
        or moved_onto_paid(order, tolerance)
        # #1922 (proposed): a tablet freed the table ("liberar-mesa") while another one added or
        # sent a dish it never saw: the release stands and the dish is kept, for a person
        or released_over_a_line(order)
        # #1854 (proposed): closed at $0.00 with no payment, and a dish no such close saw (one
        # another tablet added meanwhile, free too under a 100 % bill discount)
        or missed_by_zero_close(order)
    )


def state_flags_of_order(
    order: Order,
    ctx: PushContext,
    auto: AutoJoin = NO_AUTO_JOIN,
    unvouched: frozenset[UUID] = frozenset(),
) -> set[SyncFlag]:
    """Flags that depend only on the document as stored and on the catalog (and, for the one
    exception to `pos.void`, on the other bill of an automatic join, #1271: `auto`)."""
    flags: set[SyncFlag] = set()
    if needs_a_person(order, ctx.clock_skew_tolerance):
        flags.add(SyncFlag.sync_conflict)
    # A table of another location (a moved order, TM-850): kept as sent, a person looks.
    if (
        ctx.table_ids is not None
        and order.table_id is not None
        and order.table_id not in ctx.table_ids
    ):
        flags.add(SyncFlag.sync_conflict)
    # #1811: a dish moved to a station that is not one of the location's.
    if ctx.station_ids is not None and moved_elsewhere(order, ctx.station_ids):
        flags.add(SyncFlag.sync_conflict)
    # TM-1830 (proposed): opened on a table another bill took in, after the join (a tablet that
    # had not heard of it): kept as sent, a manager merges or moves it.
    if ctx.joined_tables is not None and on_joined_table(
        order, ctx.joined_tables, ctx.clock_skew_tolerance
    ):
        flags.add(SyncFlag.sync_conflict)
    # #1689 (proposed): a dish refund paid from a drawer that is no shift of the location the
    # server knows (unknown, or another location's): kept as sent, a person looks. Worked out
    # when the order is pushed: a drawer that reaches the server after the bill (its push
    # failed) leaves the flag until the order is pushed again.
    # TODO: #1699 work the flag out again when a shift a stored refund names arrives.
    if ctx.refund_shifts is not None and unknown_refund_shift(order, ctx.refund_shifts):
        flags.add(SyncFlag.sync_conflict)
    if ctx.menu_item_ids is not None and any(
        line.menu_item_id not in ctx.menu_item_ids for line in order.lines
    ):
        flags.add(SyncFlag.unknown_menu_item)
    if hand_over_unverified(order):  # #1602: a hand-over or reassign that moves no tip
        flags.add(SyncFlag.hand_over_unverified)
    if on_closed_bill(order):  # #2170: a dish "En espera" a closed bill did not settle
        flags.add(SyncFlag.held_on_closed_bill)
    if ctx.staff is not None:
        if not _known(order_staff(order), ctx.staff):
            flags.add(SyncFlag.unknown_staff)
        # TODO: #2316 judge each fact once, when it first arrives: today a later role change
        # adds or clears this hold on facts that came earlier.
        if not _order_has_permissions(order, ctx.staff, auto, unvouched):
            flags.add(SyncFlag.permission_missing)
    return flags


def changes_money_facts(stored: Order, pushed: Order) -> bool:
    """True when the device sends different money facts for a line or a payment the server
    already has. Those never change, so the server keeps its own and the device's amounts are
    no longer the server's. Only a client that breaks the contract does this."""
    lines = {line.id: line for line in stored.lines}
    for line in pushed.lines:
        mine = lines.get(line.id)
        if mine is not None and (line_gross(mine), mine.tax_rate) != (
            line_gross(line),
            line.tax_rate,
        ):
            return True
    payments = {payment.id: payment for payment in stored.payments}
    for payment in pushed.payments:
        kept = payments.get(payment.id)
        if kept is not None and (kept.amount, kept.tip, kept.method) != (
            payment.amount,
            payment.tip,
            payment.method,
        ):
            return True
    return False


def late_for_its_shift(
    shift_id: UUID, device_id: UUID, created_at: dt.datetime, ctx: PushContext
) -> bool:
    """Cash the count of a closed shift could not have had: it comes from another device than
    the shift's own, or it was taken after the shift was closed. What the shift's own device
    took before it closed was in the drawer it counted, whenever it reaches the server: a
    device that was offline may push the closed shift first and its payments after."""
    shift = ctx.closed_shifts.get(shift_id)
    if shift is None or shift.close is None:
        return False
    return device_id != shift.device_id or created_at > shift.close.at


def paid_into_closed_shift(stored: Order | None, pushed: Order, ctx: PushContext) -> bool:
    """A payment the server had not seen that is late for its shift."""
    seen = {payment.id for payment in stored.payments} if stored is not None else set()
    return any(
        payment.id not in seen
        and late_for_its_shift(payment.shift_id, payment.device_id, payment.created_at, ctx)
        for payment in pushed.payments
    )


def changed_into_closed_shift(stored: Order | None, merged: Order, ctx: PushContext) -> bool:
    """#1829 (proposed): a whole "Cambiar forma de pago" this push completed (its pair is in the
    merged order and was not in the stored one, whichever half came first) whose drawer had
    closed when it was made. The new payment is dated the payment it replaces, but the drawer
    gave the money back when the reversal was made: judged at the reversal's `at` and on the
    device the server stamped on it at its first receipt (#1485), so a change never reaches into
    a counted corte unflagged."""
    held = change_pairs(stored) if stored is not None else {}
    by_id = {payment.id: payment for payment in merged.payments}
    for new_id, old in change_pairs(merged).items():
        back = old.reversal
        was = held.get(new_id)
        if (was is not None and was.id == old.id) or back is None:
            continue
        new = by_id[new_id]
        if late_for_its_shift(new.shift_id, back.device_id or new.device_id, back.at, ctx):
            return True
    return False


def clock_is_off(ctx: PushContext, stamped: dt.datetime) -> bool:
    """The device's clock at the push is further than the tolerance from the server's, in
    either direction; or the instant it stamped on the document is that far in the future."""
    if ctx.received_at is None:
        return False
    limit = ctx.clock_skew_tolerance
    if ctx.sent_at is not None and abs(ctx.sent_at - ctx.received_at) > limit:
        return True
    return stamped - ctx.received_at > limit


def state_flags_of_shift(shift: Shift, ctx: PushContext) -> set[SyncFlag]:
    """Who opened and who closed it: known, and holding `pos.shift`. Worked out again on every
    push, like an order's. #1474 (proposed): a close that leaves a waiter's cash at the table
    (`hand_ins_left`) is a manager's, so its closer also holds `pos.reopen`, and the waiters it
    names are known staff (#1487: deactivated ones too, `ctx.former_staff`, so a waiter
    deactivated after the close does not flag it on every later push)."""
    if ctx.staff is None:
        return set()
    close = shift.close
    people = [shift.opened_by, close.by if close is not None else None]
    left = [h.staff_id for h in close.hand_ins_left] if close is not None else []
    flags: set[SyncFlag] = set()
    if not _known(people, ctx.staff) or not all(
        who in ctx.staff or who in ctx.former_staff for who in left
    ):
        flags.add(SyncFlag.unknown_staff)
    if not all(_allowed(ctx.staff, Permission.pos_shift, who, None) for who in people if who):
        flags.add(SyncFlag.permission_missing)
    if (
        close is not None
        and left
        and not _allowed(ctx.staff, Permission.pos_reopen, close.by, None)
    ):
        flags.add(SyncFlag.permission_missing)
    return flags


def _received_twice(movement: CashMovement, ctx: PushContext) -> bool:
    """#1496 (proposed): a receipt of the cash a closed shift left with a waiter that takes what
    the receipts of it received (`ctx.left_received`, those already held) above what the close
    left with her: most often a second receipt of the same cash, two drawers counting it. A
    second receipt of what is still owed after a correction lowered the first is no such thing;
    one for a waiter the close left nothing with, or above what it left, is (security review).
    #1502: a write-off of that cash is judged the same way, and counts as accounted for in
    `ctx.left_received` (`table_cash.left_received_of`). #1521: what the close left is read as
    the corte reads it now (`left_cash.left_by_close`), so another open shift's receipt of that
    cash the closing device had not pulled (`ctx.cross_receipts`) takes it off, at most the
    worth of the payments it covers."""
    closed, waiter = movement.from_shift_id, movement.from_staff_id
    if closed is None or waiter is None or movement.covers_payment_ids is not None:
        return False  # #1511: an open shift's receipt is judged by what it covers
    owed = _left_owed(closed, waiter, ctx, ctx.cross_receipts.values())
    return ctx.left_received.get((closed, waiter), 0) + movement.amount > owed


def _left_owed(closed: UUID, waiter: UUID, ctx: PushContext, cross: Iterable[CashMovement]) -> int:
    """#1496, #1521: what the close of `closed` left with `waiter`, read with the receipts of
    other drawers in `cross` (0 for a shift the server does not hold closed here)."""
    shift = ctx.left_closes.get(closed) or ctx.closed_shifts.get(closed)
    if shift is None or shift.close is None:
        return 0
    return left_by_close(shift, cross).get(waiter, 0)


def _taken_from_received(
    movement: CashMovement, ctx: PushContext, target: CashMovement | None
) -> bool:
    """#1521 (proposed): another open shift's receipt of a waiter's cash (`is_cross_receipt`), or
    a correction of one, that arrives once the server holds the shift it names closed and takes
    what that close left with her below what receipts and write-offs of it already accounted for
    (`ctx.left_received`): the same cash received twice, the other way round. Judged as if it
    stood (a held one is still told apart, as `_covered_twice` does); only one that takes some
    off is."""
    if movement.kind is CashMovementKind.correction:
        cross = target if target is not None and target.id == movement.corrects_id else None
    else:
        cross = movement
    if cross is None or not is_cross_receipt(cross):
        return False
    closed, waiter = cross.from_shift_id, cross.from_staff_id
    if closed is None or waiter is None or not _held_closed(closed, ctx):
        return False
    # before it: the receipt a correction points at as held (with its flags), without this one
    held = {k: m for k, m in ctx.cross_receipts.items() if k != movement.id}
    if cross is not movement:
        held[cross.id] = cross
    before = _left_owed(closed, waiter, ctx, held.values())
    after = _left_owed(
        closed, waiter, ctx, [*held.values(), movement.model_copy(update={"flags": []})]
    )
    return after < before and ctx.left_received.get((closed, waiter), 0) > after


def _covered_twice(movement: CashMovement, ctx: PushContext) -> bool:
    """#1511 (proposed): a receipt that covers a payment another receipt the server holds
    already covers (`ctx.covered_payments`): most often a waiter's cash received in two drawers,
    her shift's and another open shift's. Its own id is not another receipt. #1576: a payout of a
    waiter's card tips that pays a tip another payout already paid is flagged the same way;
    #1591: against payouts only (`tip_payout.paid_twice`), and a receipt against receipts only."""
    if movement.kind is CashMovementKind.tip_payout:
        return paid_twice(movement, ctx)
    if movement.kind is not CashMovementKind.cash_in or movement.covers_payment_ids is None:
        return False
    held = ctx.covered_payments
    return any(held.get(i, movement.id) != movement.id for i in movement.covers_payment_ids)


def _held_closed(named: UUID | None, ctx: PushContext) -> bool:
    return named is not None and (named in ctx.left_closes or named in ctx.closed_shifts)


def flags_of_cash_movement(
    movement: CashMovement,
    ctx: PushContext,
    target: CashMovement | None = None,
    held: Held | None = None,
) -> set[SyncFlag]:
    """Raised once, when the movement arrives (it is append-only). Its maker or its authorizer
    needs `pos.cash_movement`, and `pos.reopen` too for a receipt of a closed shift's cash
    (`from_shift_id`, #1487); such a receipt of cash another receipt the server holds already
    received is `duplicate_hand_in` (#1496, `_received_twice`). One that names another device
    than the one pushing it is held `identity_unverified` (#1032): its manager proof is of the
    pushing device's, and the drawer it says it came from is not vouched for. #1524: `target` is
    the movement a correction points at, when the server holds it (None: it does not, and the
    correction is a manager's). #1760: `held`, the other movements the server holds, by id, to
    follow a chain of corrections past `target`. Stored, never refused."""
    flags: set[SyncFlag] = set()
    if movement.device_id != ctx.device_id:
        flags.add(SyncFlag.identity_unverified)
    if ctx.staff is not None:
        # #1474: the waiter a "Recibir" names is staff the server knows, too; #1485: one
        # deactivated since may still hand over what she holds (`ctx.former_staff`)
        source = movement.from_staff_id
        if not _known([movement.created_by, movement.authorized_by], ctx.staff) or (
            source is not None and source not in ctx.staff and source not in ctx.former_staff
        ):
            flags.add(SyncFlag.unknown_staff)
        if not _allowed(
            ctx.staff, Permission.pos_cash_movement, movement.created_by, movement.authorized_by
        ):
            flags.add(SyncFlag.permission_missing)
        # #1487 (proposed): receiving what a closed shift left with a waiter is a manager's, as
        # the close that left it was (`state_flags_of_shift`); #1502: so is writing it off (a
        # `write_off` always names the closed shift)
        # #1511: receiving another OPEN shift's cash (it names the payments) is a cashier's; one
        # that names a shift the server holds closed is still a manager's (security review), and
        # it receives nothing there while flagged (`table_cash.CROSS_HELD_BY`)
        named = movement.from_shift_id
        manager = named is not None and (_held_closed(named, ctx) or not is_cross_receipt(movement))
        # #1524: correcting such a receipt once the server holds the named shift closed changes
        # that closed corte, so it is a manager's too; it changes nothing there while flagged
        # (`table_cash.CROSS_HELD_BY`). One whose target the server does not hold (it arrived
        # first, or names a movement it never had) cannot be told apart from such a correction,
        # so it is a manager's too (security review); a tablet pushes the receipt first.
        # #1527: so is correcting a receipt of a closed shift's left cash (`is_left_receipt`, a
        # manager's itself): it changes what that corte says was received after the close, and
        # changes nothing there while flagged (`table_cash.received_after_close`)
        # #1760 (proposed, "corrige-su-cajon"): so is a correction of a movement the server holds
        # in another shift: it counts in no drawer nor expense (`correction_chain`), and a tablet
        # writes a correction in its movement's own shift (skeptic review round 1)
        if movement.kind is CashMovementKind.correction:
            aimed = target if target is not None and target.id == movement.corrects_id else None
            if (
                aimed is None
                or aimed.shift_id != movement.shift_id
                or is_left_receipt(aimed)
                or (is_cross_receipt(aimed) and _held_closed(aimed.from_shift_id, ctx))
            ):
                manager = True
        if manager and not _allowed(
            ctx.staff, Permission.pos_reopen, movement.created_by, movement.authorized_by
        ):
            flags.add(SyncFlag.permission_missing)
    if (
        _received_twice(movement, ctx)
        or _covered_twice(movement, ctx)
        or _taken_from_received(movement, ctx, target)
    ):
        flags.add(SyncFlag.duplicate_hand_in)
    # #1591 (proposed): a payout of card tips that is not its waiter's, not their sum, or paid
    # by the cashier to herself; #1758 (proposed): or a correction of a payout the server holds,
    # #1760: through a whole chain of the corrections it holds
    flags |= payout_flags(movement, ctx)
    if corrects_a_payout(movement, target, held):
        flags.add(SyncFlag.tip_amount_mismatch)
    if late_for_its_shift(movement.shift_id, movement.device_id, movement.created_at, ctx):
        flags.add(SyncFlag.shift_closed)
    if clock_is_off(ctx, movement.created_at):
        flags.add(SyncFlag.clock_skew)
    return flags
