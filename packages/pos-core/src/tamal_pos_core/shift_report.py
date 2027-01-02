"""The shift report ('corte de caja') from the documents (contract 03 section 4 rule 14, section
5.2 "What counts as a void", section 5.5; `tamal_contracts.pos.ShiftReport`).

The server answers it (`GET /v1/pos/shifts/{id}/report`, `GET /v1/shifts/{id}`) and a tablet
prints the same sum of its own documents. Every number is a sum of integer centavos the totals
engine already computed on the documents: nothing is divided or rounded here.

What it counts (since v0.9, #358; v0.10, #377 to #380):

- **Whose sale** (`sale_shift_id`): an order's sale counts in one shift only, decided when the
  order first ended: the shift of its closing payment then; an order with no payment of a
  shift of its location, the shift open where it ended. A later reopen, refund or payment never
  moves it, and an open order that never ended is in no shift's sale yet. Only orders of the
  shift's own location count: a payment of another location's order that names the shift is
  in no number (#292).
- **Tickets** (`orders_closed`, `orders_cancelled`, `orders_reopened`): every order whose sale
  is the shift's but one merged into another with no line and no payment left
  (`counts_as_ticket`): it is kept only for its voids, as `sale_ticket.voids_only` is in the
  sales facts (#337). The facts also mark a merged-away order a person cleared whose lines
  count in another order, payment or not (#457); the server passes those (`voids_only`), so
  its report counts them as no ticket and no sale, like the day's sales, while their payments
  stay in the money and in `paid_not_in_sales` (#472). A tablet's own sum knows no clearance.
  Since #1922 (proposed) a table released with nothing on it is no ticket either
  (`release.released_to_nothing`).
- **Sales** (`net_sales`, `tax`, `discounts`, `courtesies`): those closed tickets' totals.
  #1994 (proposed, "fuga-gerente"): less what a walkout left unpaid, and its share of IVA
  (`walkout.sale_total`, `sale_tax`); `walkout_items` lists each walkout apart.
- **Voids**: the lines voided after a station got them, of every order whose sale is the shift's.
- **Money** (`tips`, `by_method`, `expected_cash`): the counted payments in the shift's drawer
  (`shifts.drawer_of`, `shifts.counted`), of the location's orders, whatever shift their sale
  is in, and its cash movements (`expected_cash_of`). A payment taken after its shift's close
  is in the drawer of the shift opened next on that register and open then, else still the
  closed shift's (review R2-M1 of #377); the next shift lists it in `paid_into_closed`.
  `paid_not_in_sales` and `sales_paid_elsewhere` say how far the money and the sales differ.
- **Strays** (`stray_payments`): the live payments of the location's orders of the shift's
  business date that name no shift the caller knows of the location (#292). In no number.
- **After the close** (`after_close`): what changed since the cashier counted (#377).
- **Moved sales** (`moved_sales`, since v0.17, #383): the sales that left the shift, or came
  into it, after the server stored its close (`tamal_pos_core.moved_sales`). Only with
  `receipts`: a tablet's own sum has none.
- **Long lists** (since v0.12, #384): `stray_payments`, `after_close`, `paid_into_closed` and
  (v0.17) `moved_sales` keep at most `SHIFT_REPORT_LIST_MAX` rows each (`_kept`: in
  `after_close` the rows that touch the counted cash first, the kinds taking turns, biggest
  first; in the others the biggest amounts), still in their own order;
  `*_omitted` counts the rest. The numbers above count every payment, listed or not.

Held orders and orders before the location's Tamal start date are counted like any other: the
report is the drawer, and their cash is in it. The sales facts leave them out
(`docs/decisions/pos-sync.md`). One exception (since v0.53.0, #950): the `qr` payments of an
order marked `device_qr_fact` (a device made them; only the server may) are no money collected.
They are in no sum (`by_method`, `tips`, the expected cash, `paid_not_in_sales`,
`sales_paid_elsewhere`) and `qr_in_review` lists them apart with who entered each; the order's sale
still counts.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping, Sequence
from decimal import Decimal
from typing import Any
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.money import courtesy_units, discount_amount
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import (
    SHIFT_REPORT_LIST_MAX,
    AfterClose,
    AfterCloseKind,
    CashMovement,
    CashMovementKind,
    ChangeFix,
    CourtesyItem,
    DiscountItem,
    DiscountKind,
    DishRefund,
    HandIn,
    MethodTotal,
    MovedSale,
    Order,
    OrderEventKind,
    OrderLine,
    OrderStatus,
    Payment,
    PaymentMethod,
    QrInReview,
    RemakeItem,
    ReversedPayment,
    Shift,
    ShiftReport,
    StrayPayment,
    SyncFlag,
    TipPaidReversed,
    VoidItem,
    WaiterTipsOwed,
    Walkout,
)
from tamal_pos_core.change_fix import change_fix_rows
from tamal_pos_core.change_method import change_pairs
from tamal_pos_core.corte_detail import (
    off_menu_items,
    people_of,
    remake_items,
    reversed_payments,
    void_items,
)
from tamal_pos_core.corte_discounts import discount_items, reason_totals
from tamal_pos_core.corte_walkouts import walkout_items
from tamal_pos_core.dish_refund import tip_refunded_at
from tamal_pos_core.money_cap import at_the_cap, capped, warn_capped
from tamal_pos_core.moved_sales import Receipts, moved_sales
from tamal_pos_core.open_orders import (
    kept_open_orders,
    open_orders_due,
    open_orders_of,
    paid_on_open_orders,
)
from tamal_pos_core.over_drawer import over_drawer_cash_outs
from tamal_pos_core.owing_orders import kept_owing_orders, owing_orders_due, owing_orders_of
from tamal_pos_core.recount_pin import recount_people
from tamal_pos_core.release import released_to_nothing
from tamal_pos_core.remakes import remake_totals
from tamal_pos_core.safe_drop import safe_drops_of, safe_drops_over
from tamal_pos_core.sale_shift import NO_PAYMENT_DAYS as NO_PAYMENT_DAYS
from tamal_pos_core.sale_shift import first_end as first_end
from tamal_pos_core.sale_shift import first_end_of
from tamal_pos_core.sale_shift import sale_shift_id as sale_shift_id
from tamal_pos_core.shifts import (
    at_table,
    counted,
    counted_payments_of,
    dish_refunds_of,
    drawer_of,
    expected_cash_of,
    kitchen_voids,
    late_reversals,
    reverted_received_here,
    standing_count,
    standing_float,
    table_cash_of,
)
from tamal_pos_core.strays import stray_payments
from tamal_pos_core.table_cash import (
    TableCash,
    received_after_close,
    written_off_after_close,
)
from tamal_pos_core.tip_payout import paid_then_reversed, tips_owed_by_waiter, tips_paid_of
from tamal_pos_core.voided_qty import counts_as_void, voided_gross
from tamal_pos_core.walkout import sale_tax, sale_total

UNKNOWN_CASHIER = "?"
"""`cashier_name` of a person the server does not know (the mock prints the same)."""


# `_BY_DAY` (apps/api, v1/sales_report.py) repeats this rule in SQL: change both.
def counts_as_ticket(order: Order, *, voids_only: Collection[UUID] = ()) -> bool:
    """False for an order merged into another with no line that counts and no live payment: it
    stays only for its voids (#337); and for a merged-away order in `voids_only`, the server's
    facts for one a person cleared whose lines count in another order (#472). Any other order
    of a shift is a ticket, but a table released with nothing on it (#1922, proposed)."""
    if released_to_nothing(order):
        return False
    if order.merged_into_order_id is None:
        return True
    if order.id in voids_only:
        return False
    lines = any(line.void is None and line.superseded_by is None for line in order.lines)
    paid = any(payment.reversal is None for payment in order.payments)
    return lines or paid


def _hand_ins(
    payments: Iterable[Payment],
    cash: TableCash,
    later: Mapping[UUID, int],
    off: Mapping[UUID, int],
    reverted_here: Mapping[UUID, int],
) -> list[HandIn]:
    """#1250, #1449 (proposed): one line per person for the cash in the shift's money (the counted
    payments, so a refund that left the money leaves this too, as it leaves `by_method`) that a
    waiter took at the table (`Payment.at_table`). It is in no `expected_cash` until the cashier
    receives it: `received` is what she did (`received_from`), `pending` what she still has to
    hand over (#1475: `table_cash`), and (#1824) `reverted` what she handed over of payments
    reversed since (`reverted_here`: of another open shift's cash this drawer received too), so
    a person whose only cash here was so reversed has a line too. By person id as text, so any
    order of payments ends the same.
    #1487 (proposed): `later` is what later shifts received from her of what she still had to
    hand over here (`received_after_close`); at most that comes out of `pending`. #1502
    (proposed): `off` is what managers wrote off of it (`written_off_after_close`); at most what
    the receipts left comes out of `pending` too (a receipt is real cash, so it counts first)."""
    rows: dict[UUID, list[Payment]] = {}
    for pay in payments:
        if at_table(pay):
            rows.setdefault(pay.created_by, []).append(pay)
    for who, row in cash.by_person.items():
        # #1824: one who handed over cash of a payment reversed since has a line too
        if row.pending > 0 or row.reverted > 0:
            rows.setdefault(who, [])
    for who, amount in reverted_here.items():
        if amount > 0:
            rows.setdefault(who, [])
    hands: list[HandIn] = []
    for who, mine in sorted(rows.items(), key=lambda item: str(item[0])):
        held = cash.by_person.get(who)
        owed = held.pending if held else 0
        after = min(later.get(who, 0), owed)
        gone = min(off.get(who, 0), owed - after)
        hands.append(
            HandIn(
                staff_id=who,
                count=len(mine),
                amount=capped(pay.amount for pay in mine),
                tips=capped(pay.tip for pay in mine),
                received=min(held.received if held else 0, MAX_CENTS),
                pending=min(owed - after - gone, MAX_CENTS),
                received_after_close=min(after, MAX_CENTS),
                written_off=min(gone, MAX_CENTS),
                # #1522: what other open shifts' drawers received of it (`WaiterCash.elsewhere`)
                received_elsewhere=min(held.elsewhere if held else 0, MAX_CENTS),
                # #1824: what she handed over here of payments reversed since
                reverted=min((held.reverted if held else 0) + reverted_here.get(who, 0), MAX_CENTS),
            )
        )
    return hands


def _paid(
    o: Order,
    pay: Payment,
    known: Mapping[UUID, Shift],
    closed: Collection[int],
    at: dt.datetime | None = None,
) -> AfterClose:
    drawer = drawer_of(pay, known.values(), closed_weekdays=closed)
    return AfterClose(
        kind=AfterCloseKind.paid, at=at or pay.created_at, order_id=o.id, folio=o.folio,
        payment_id=pay.id, amount=pay.amount, shift_id=pay.shift_id,
        drawer_shift_id=drawer if drawer in known else None,
    )  # fmt: skip


def _paid_into_closed(
    shift: Shift,
    taken: list[Order],
    known: Mapping[UUID, Shift],
    closed: Collection[int],
    review: Collection[UUID] = (),
) -> list[AfterClose]:
    """The payments in the shift's money that name another shift: taken into an earlier shift
    of its register after that one's close (review R2-M1 of #377), by `at`. Never a payment in
    review (#950): it is no money, and `qr_in_review` lists it."""
    found = [
        _paid(o, pay, known, closed)
        for o in taken
        for pay in o.payments
        if pay.id not in review
        and pay.shift_id != shift.id
        and counted(shift, pay, known.values(), closed_weekdays=closed)
    ]
    return sorted(found, key=lambda c: (c.at, c.order_id, str(c.payment_id)))


def _refund_listed_by(
    shift: Shift, pay: Payment, known: Mapping[UUID, Shift], weekdays: Collection[int]
) -> bool:
    """Whether the shift lists a reversed payment's refund: it is the payment's drawer, or
    (#410, since v0.23) the payment names it and was given back before its drawer, a shift
    opened after it, opened: the cash never reached that drawer, so the closed shift that
    lists the payment lists the refund too."""
    drawer = drawer_of(pay, known.values(), closed_weekdays=weekdays)
    if drawer == shift.id:
        return True
    later = known.get(drawer)
    return (
        pay.shift_id == shift.id
        and pay.reversal is not None
        and later is not None
        and pay.reversal.at < later.opened_at
    )


def _after_close(
    shift: Shift,
    sold: list[Order],
    taken: list[Order],
    known: Mapping[UUID, Shift],
    weekdays: Collection[int],
    review: Collection[UUID] = (),
) -> list[AfterClose]:
    """What changed after the shift's close (#377), by `at`: of the orders whose sale is the
    shift's, a first close (#383), the reopens, cancels and kitchen voids, and the payments
    into any shift taken after it; the shift's own payments taken after it; and the payments
    in its drawer reversed after it, and (since v0.23, #410) its own payments taken after it
    and reversed before their drawer, a shift opened after them, opened (`_refund_listed_by`).
    A `paid` row says whose money holds the payment (`drawer_of`). Nothing while the shift is
    open."""
    if shift.close is None:
        return []
    closed = shift.close.at
    kinds = {OrderEventKind.reopened: AfterCloseKind.reopened}
    kinds[OrderEventKind.cancelled] = AfterCloseKind.cancelled
    found = [
        AfterClose(kind=kinds[e.kind], at=e.at, order_id=o.id, folio=o.folio)
        for o in sold
        for e in o.events
        if e.kind in kinds and e.at > closed
    ]
    for o in sold:
        ended = first_end_of(o)
        if ended is not None and ended[2] is OrderEventKind.closed and ended[0] > closed:
            found.append(
                AfterClose(kind=AfterCloseKind.closed, at=ended[0], order_id=o.id, folio=o.folio)
            )
    found += [
        AfterClose(
            kind=AfterCloseKind.voided, at=line.void.at, order_id=o.id, folio=o.folio,
            line_id=line.id, amount=voided_gross(o.lines, line),
        )
        for o in sold
        for line in o.lines
        if line.void is not None and counts_as_void(o.lines, line) and line.void.at > closed
    ]  # fmt: skip
    mine = {o.id for o in sold}
    for o in {o.id: o for o in [*sold, *taken]}.values():
        # #1829: a whole change's new payment is dated the one it replaced, but was taken when
        # its reversal was made: after the close, it is listed as paid then (flagged
        # `shift_closed` when pushed)
        swapped = {
            new_id: old.reversal.at
            for new_id, old in change_pairs(o).items()
            if old.reversal is not None
        }
        for pay in o.payments:
            if pay.id in review:  # #950: no money, so no "paid" or "refunded" row
                continue
            taken_at = swapped.get(pay.id, pay.created_at)
            if taken_at > closed and (pay.shift_id == shift.id or o.id in mine):
                found.append(_paid(o, pay, known, weekdays, taken_at))
            # TODO: #1567 list a refund of this drawer stored after the close, as #1560 does
            if (
                pay.reversal is not None
                and pay.reversal.at > closed
                and _refund_listed_by(shift, pay, known, weekdays)
            ):
                found.append(
                    AfterClose(
                        kind=AfterCloseKind.refunded, at=pay.reversal.at, order_id=o.id,
                        folio=o.folio, payment_id=pay.id, amount=pay.amount,
                    )
                )  # fmt: skip
    return sorted(found, key=lambda c: (c.at, c.order_id, c.kind, str(c.payment_id or c.line_id)))


# TODO: #1613 list the no-PIN `undo_charge` reversals (cash and card) by method and person.
def shift_report(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    location_name: str,
    names: Mapping[UUID, str],
    shifts: Iterable[Shift],
    receipts: Receipts | None = None,
    closed_weekdays: Collection[int] = (),
    voids_only: Collection[UUID] = (),
    waiters_collect: bool = False,
    tip_payouts: Iterable[CashMovement] = (),
    off_menu: Collection[UUID] = frozenset(),
) -> ShiftReport:
    """The report of `shift`. `orders` and `cash_movements` may hold others: only what is the
    shift's, of its own location, is counted, but for a later shift's receipt that names this
    one (#1487, `CashMovement.from_shift_id`, `HandIn.received_after_close`). `shifts` are the
    location's other shifts the caller holds: every one the payments of `orders` name (a payment
    into one it lacks reads as a stray, and is never an order's closing payment), and every one
    open while this one was (an order with no payment may be theirs). A tablet passes its open
    shifts and its snapshot's `payment_shifts` (#380). `names` gives each person's name as it is
    printed; a person it does not have is left out of `staff_names`. `receipts` (the server and
    the mock only) says when each fact was first stored, so the report lists the sales that moved
    after the count (`moved_sales`, #383); without it that list is empty. `closed_weekdays` are
    the shift's location's (`Location.closed_weekdays`): the register's next drawer is counted in
    open days (`shifts.drawer_of`, #410). `voids_only` (the server only, #472) are the orders
    whose sales facts count no ticket (`sale_ticket.voids_only`): a merged-away one among them
    is no ticket here either (`counts_as_ticket`). #1632: `waiters_collect` is the location's
    (`Location.waiters_collect`): only then are tips owed to waiters (`tips_owed_to_waiters`);
    `tip_payouts` are other drawers' payouts that may pay this shift's tips (the server reads
    them apart; a caller whose `cash_movements` hold every movement passes none). #1930
    (proposed): `off_menu` are the catalog's off-menu items (`MenuItem.off_menu`): the corte lists
    their lines on its closed sales apart (`off_menu_items`)."""
    known = {s.id: s for s in shifts if s.location_id == shift.location_id} | {shift.id: shift}
    week = closed_weekdays
    ours = [order for order in orders if order.location_id == shift.location_id]
    taken = [
        o
        for o in ours
        if any(
            pay.shift_id == shift.id
            or drawer_of(pay, known.values(), closed_weekdays=week) == shift.id
            for pay in o.payments
        )
    ]
    sales = {o.id: sale_shift_id(o, known.values()) for o in ours}
    sold = [o for o in ours if sales[o.id] == shift.id]
    tickets = [order for order in sold if counts_as_ticket(order, voids_only=voids_only)]
    closed = [order for order in tickets if order.status is OrderStatus.closed]
    in_sales = {order.id for order in closed}
    counted_all = counted_payments_of(shift, taken, shifts=known.values(), closed_weekdays=week)
    # #950: a `qr` payment of an order a device made one on is no money in hand: it is listed
    # apart, and every sum below leaves it out
    review_ids = _in_review_ids(ours)
    payments = [pay for pay in counted_all if pay.id not in review_ids]
    in_review = _qr_in_review(taken, counted_all, review_ids)
    listed_movements = list(cash_movements)
    movements = sorted(
        (m for m in listed_movements if m.shift_id == shift.id),
        key=lambda m: (m.created_at, m.id),
    )
    # #1539: a carried take-off whose take-off is on a bill sold in another shift counts there;
    # a bill no shift sells backs none (security round 1: its take-off would show nowhere)
    sold_somewhere = [o for o in ours if sales[o.id] is not None]
    voids_count, voids_amount = kitchen_voids(sold, sold_somewhere)
    # #1597 (proposed): the dishes remade on this shift's sales, like its voids
    remakes_count, remakes_cost, remakes_without_cost = remake_totals(sold)
    by_method = [
        MethodTotal(
            method=method,
            count=len(mine),
            amount=capped(pay.amount for pay in mine),
            tips=capped(pay.tip for pay in mine),
        )
        for method in PaymentMethod
        if (mine := [pay for pay in payments if pay.method is method])
    ]
    # #1824 (review round 2): reversals the server stored after it stored this close never lower
    # it, however their device dated them (none in a tablet's own sum)
    late = (
        frozenset()
        if receipts is None
        else late_reversals(shift, receipts.closes.get(shift.id), receipts.reversals)
    )
    # #962: a rogue tablet's pushes can sum past the cap; the corte still builds
    expected = max(
        -MAX_CENTS,
        min(
            MAX_CENTS,
            # #1511: with other shifts' receipts that name this one
            expected_cash_of(
                shift,
                ours,
                listed_movements,
                shifts=known.values(),
                closed_weekdays=week,
                late_reversals=late,
            ),
        ),
    )
    # #1656 (proposed, "retiro-fuerte"): the drops to the safe, apart; how far below zero they
    # left the drawer (the same `expected` the corte prints as "Debía haber")
    drops = safe_drops_of(shift.id, movements)
    count = standing_count(shift)
    in_money = {pay.id for pay in payments}
    people = {shift.opened_by, *(m.created_by for m in movements)}
    people |= {m.authorized_by for m in movements if m.authorized_by is not None}
    # #2063: whose cash a receipt, a write-off or a payout is
    people |= {m.from_staff_id for m in movements if m.from_staff_id is not None}
    if shift.close is not None:
        people.add(shift.close.by)
    people |= recount_people(shift)  # #175: who counted again, and who allowed it
    strays = stray_payments(shift, ours, set(known))
    after = _after_close(shift, sold, taken, known, week, review_ids)
    into_closed = _paid_into_closed(shift, taken, known, week, review_ids)
    moved = [] if receipts is None else moved_sales(shift, ours, known, receipts)
    moved_kept = _kept(moved, [-m.amount for m in moved])
    people |= {m.other_cashier_id for m in moved_kept if m.other_cashier_id is not None}
    people |= {r.created_by for r in _kept(in_review, [-(r.amount + r.tip) for r in in_review])}
    hands = _hand_ins(
        payments,
        # #1511: with the receipts of other open shifts that name this one (`is_cross_receipt`)
        table_cash_of(
            shift,
            taken,
            listed_movements,
            shifts=known.values(),
            closed_weekdays=week,
            in_money=payments,
        ),
        # #1487: what later shifts received of what this one's close left (their movements)
        received_after_close(shift.id, listed_movements),
        # #1502: what managers wrote off of it
        written_off_after_close(shift.id, listed_movements),
        # #1824: other open shifts' waiters' cash this drawer received, reversed since
        reverted_received_here(
            shift, ours, listed_movements, shifts=known.values(), closed_weekdays=week, late=late
        ),
    )
    hands_kept = _kept(hands, [-(h.amount + h.tips) for h in hands])
    people |= {h.staff_id for h in hands_kept}
    # #1592 (proposed, "pagada-sin-ganar"): this drawer's payments reversed after (or before) a
    # payout of any drawer paid their tip: paid, no longer earned, listed for a manager
    # TODO: #1660 rank and cap a row by what its payout paid, and list a stray payment's somewhere.
    reversed_here = [
        pay
        for o in taken
        for pay in o.payments
        # #1679 (proposed): or whose tip a dish refund gave back
        if (pay.reversal is not None or tip_refunded_at(o, pay.id) is not None)
        and drawer_of(pay, known.values(), closed_weekdays=week) == shift.id
    ]
    unearned = paid_then_reversed(reversed_here, ours, [*listed_movements, *tip_payouts])
    # #1679 (proposed, "devolver-platillo"): the dishes this drawer refunded on closed bills
    refunds = dish_refunds_of(shift, ours, shifts=known.values(), closed_weekdays=week)
    # #1689 (proposed): a flagged row (`over`, `unverified`) is listed before any clean one, so
    # the cap never leaves out the one a manager must check; then the biggest
    refunds_kept = _kept(
        refunds, [(not (r.over or r.unverified), -(r.amount + r.tip)) for r in refunds]
    )
    people |= {r.authorized_by for r in refunds_kept if r.authorized_by is not None}
    # #1810 (proposed, "corregir-cambio"): the change corrections of this drawer's cash payments;
    # a marked one first, so the cap never leaves out the one a manager must check
    fixes = change_fix_rows(ours, in_money)
    fixes_kept = _kept(fixes, [(f.counted, -abs(f.difference)) for f in fixes])
    people |= {f.by for f in fixes_kept}
    people |= {f.authorized_by for f in fixes_kept if f.authorized_by is not None}
    unearned_kept = _kept(unearned, [-r.tip for r in unearned])
    people |= {r.staff_id for r in unearned_kept}
    # #1994 (proposed, "fuga-gerente"): the bills a guest left without paying: no sale
    walkouts = walkout_items(closed)
    walkouts_kept = _kept(walkouts, [-w.amount for w in walkouts])
    people |= {w.waiter_id for w in walkouts_kept}
    people |= {w.authorized_by for w in walkouts_kept if w.authorized_by is not None}
    # TM-2298 (proposed): what of the tips is owed to each waiter, the biggest first, named
    owed_by = (
        tips_owed_by_waiter(payments, ours, [*listed_movements, *tip_payouts])
        if waiters_collect
        else {}
    )
    owed_rows = [
        WaiterTipsOwed(staff_id=who, amount=min(amount, MAX_CENTS))
        for who, amount in sorted(owed_by.items(), key=lambda item: (-item[1], str(item[0])))
    ]
    owed_kept = owed_rows[:SHIFT_REPORT_LIST_MAX]  # already the biggest first
    people |= {r.staff_id for r in owed_kept}
    # TM-2298 (skeptic review round 1): the tips this drawer's payouts paid that are not in its
    # money (another shift's, or reversed before this close), taken off under the tips
    paid_by = tips_paid_of([*listed_movements, *tip_payouts], orders=ours)
    # (round 2: apart from what they paid that pays no tip at all, "Pagadas sin propina")
    paid_outside, paid_unmatched = _payout_split(
        [m for m in movements if m.kind is CashMovementKind.tip_payout],
        {pay.id for pay in payments},
        {pay.id: pay.tip for o in ours for pay in o.payments},
        paid_by,
    )
    courtesies = _courtesies(closed)
    for c in _kept(courtesies, [-c.amount for c in courtesies]):
        people.add(c.by)
        if c.authorized_by is not None:
            people.add(c.authorized_by)
    # #1800 (proposed, "descuentos-en-corte"): each other discount, one row each, and by reason
    discounts = discount_items(closed)
    discounts_kept = _kept(discounts, [-d.amount for d in discounts])
    for d in discounts_kept:
        people.add(d.by)
        if d.authorized_by is not None:
            people.add(d.authorized_by)
    # #1686 (proposed, "corte-con-detalle"): each void, remake and reversed payment, one row each
    voids = void_items(sold, sold_somewhere)
    voids_kept = _kept(voids, [-v.amount for v in voids])
    remakes = remake_items(sold)
    remakes_kept = _kept(remakes, [-(m.waste_cost or 0) for m in remakes])
    reversals = reversed_payments(
        reversed_here, taken, {r.payment_id: r.staff_id for r in unearned}
    )
    reversals_kept = _kept(reversals, [-(r.amount + r.tip) for r in reversals])
    people |= people_of(voids_kept, remakes_kept, reversals_kept)
    # #1930 (proposed, "platillo-libre"): the dishes not on the menu the closed sales sold
    off_menu_rows = off_menu_items(closed, off_menu)
    # the payments in the money of orders whose sale is not a closed ticket of the shift
    not_in_sales = {
        str(o.id): [
            pay
            for pay in counted_payments_of(shift, [o], shifts=known.values(), closed_weekdays=week)
            if pay.id not in review_ids
        ]
        for o in taken
        if o.id not in in_sales
    }
    open_rows = open_orders_of(shift, ours)  # #1822: the tables open at the cut
    owing_rows = owing_orders_of(closed)  # #2168: the closed bills that still owe
    report = ShiftReport(
        shift=shift,
        location_name=location_name,
        cashier_name=names.get(shift.opened_by, UNKNOWN_CASHIER),
        staff_names={who: names[who] for who in people if who in names},
        orders_closed=len(closed),
        orders_cancelled=sum(1 for o in tickets if o.status is OrderStatus.cancelled),
        orders_reopened=sum(1 for o in tickets if o.reopen_count > 0),
        net_sales=capped(sale_total(o) for o in closed),
        tax=capped(sale_tax(o) for o in closed),
        tips=capped(pay.tip for pay in payments),
        discounts=capped(o.totals.discount for o in closed),
        courtesies=capped(c.amount for c in courtesies),
        courtesy_items=_kept(courtesies, [-c.amount for c in courtesies]),
        courtesy_items_omitted=_omitted(courtesies),
        discount_items=discounts_kept,
        discount_items_omitted=_omitted(discounts),
        discount_reasons=reason_totals(discounts),
        courtesy_reasons=reason_totals(courtesies),
        voids_count=voids_count,
        voids_amount=min(voids_amount, MAX_CENTS),
        remakes_count=remakes_count,
        remakes_cost=remakes_cost,
        remakes_without_cost=remakes_without_cost,
        void_items=voids_kept,
        void_items_omitted=_omitted(voids),
        remake_items=remakes_kept,
        remake_items_omitted=_omitted(remakes),
        off_menu_items=off_menu_rows[:SHIFT_REPORT_LIST_MAX],
        off_menu_items_omitted=max(0, len(off_menu_rows) - SHIFT_REPORT_LIST_MAX),
        reversed_payments_count=len(reversals),
        reversed_payments_amount=capped(r.amount for r in reversals),
        reversed_payments=reversals_kept,
        reversed_payments_omitted=_omitted(reversals),
        # #1632 (proposed): what this drawer paid out to waiters, and what of its tips is owed
        tips_paid_to_waiters=capped(
            m.amount for m in movements if m.kind is CashMovementKind.tip_payout
        ),
        tips_owed_to_waiters=min(MAX_CENTS, sum(owed_by.values())),
        tips_owed_by_waiter=owed_kept,
        tips_owed_by_waiter_omitted=max(0, len(owed_rows) - SHIFT_REPORT_LIST_MAX),
        # TM-2298 (proposed): the cash tips waiters took at the table and keep (the hand-ins')
        tips_kept_by_waiters=capped(pay.tip for pay in payments if at_table(pay)),
        tips_paid_outside=paid_outside,
        tips_paid_unmatched=paid_unmatched,
        tips_paid_reversed=capped(r.tip for r in unearned),
        tips_paid_reversed_items=unearned_kept,
        tips_paid_reversed_omitted=_omitted(unearned),
        dish_refunds=capped(r.amount for r in refunds),
        dish_refund_tips=capped(r.tip for r in refunds),
        dish_refund_items=refunds_kept,
        dish_refund_items_omitted=_omitted(refunds),
        walkouts_count=len(walkouts),
        walkouts_amount=capped(w.amount for w in walkouts),
        walkout_items=walkouts_kept,
        walkout_items_omitted=_omitted(walkouts),
        change_fixed=max(-MAX_CENTS, min(MAX_CENTS, sum(f.difference for f in fixes))),
        change_fix_items=fixes_kept,
        change_fix_items_omitted=_omitted(fixes),
        by_method=by_method,
        cash_movements=movements,
        safe_drops=drops,
        safe_drops_over=safe_drops_over(drops, expected),
        # TM-2278 (proposed, "salida-aviso"): the Salidas that took the drawer below zero
        over_drawer_cash_outs=over_drawer_cash_outs(shift.id, movements, expected),
        opening_float=standing_float(shift),
        expected_cash=expected,
        counted_cash=count,
        difference=None if count is None else max(-MAX_CENTS, min(MAX_CENTS, count - expected)),
        paid_not_in_sales=capped(pay.amount for row in not_in_sales.values() for pay in row),
        # #1822 (proposed, "mesas-abiertas"): the part of it on tables open at the cut
        paid_on_open_orders=paid_on_open_orders(shift, taken, not_in_sales),
        open_orders=kept_open_orders(open_rows),
        open_orders_count=len(open_rows),
        open_orders_due=open_orders_due(open_rows),
        owing_orders=kept_owing_orders(owing_rows),
        owing_orders_count=len(owing_rows),
        owing_orders_due=owing_orders_due(owing_rows),
        sales_paid_elsewhere=capped(
            pay.amount
            for o in closed
            for pay in o.payments
            if pay.reversal is None and pay.id not in in_money and pay.id not in review_ids
        ),
        qr_in_review=_kept(in_review, [-(r.amount + r.tip) for r in in_review]),
        qr_in_review_omitted=_omitted(in_review),
        qr_in_review_amount=capped(r.amount for r in in_review),
        qr_in_review_tips=capped(r.tip for r in in_review),
        # #416: junk strays cost nothing and can push a real one out of these 50; the back office
        # pages through every one, in this same order (`strays.stray_payments_page`)
        stray_payments=_kept(strays, [-(s.amount + s.tip) for s in strays]),
        stray_payments_omitted=_omitted(strays),
        after_close=_kept(after, _turns(after, _counted_cash(after, taken, payments))),
        after_close_omitted=_omitted(after),
        paid_into_closed=_kept(into_closed, [-c.amount for c in into_closed]),
        paid_into_closed_omitted=_omitted(into_closed),
        moved_sales=moved_kept,
        moved_sales_omitted=_omitted(moved),
        hand_ins=hands_kept,
        hand_ins_omitted=_omitted(hands),
    )
    # #972: a sum at the cap says "at least this much"; a log tells a person to look
    warn_capped(
        "shift report",
        at_the_cap(report),
        location_id=shift.location_id,
        shift_id=shift.id,
    )
    return report


# `_BY_DAY` (apps/api, v1/sales_report.py) repeats this rule in SQL: change both.
def _payout_split(
    payouts: Iterable[CashMovement],
    in_money: Collection[UUID],
    tips: Mapping[UUID, int],
    paid_by: Mapping[UUID, UUID],
) -> tuple[int, int]:
    """TM-2298 (proposed, skeptic review rounds 1 and 2): of this drawer's payouts (all of them,
    as `tips_paid_to_waiters`), what paid tips outside this corte's money (`in_money`) and what
    paid no tip at all. Each payout pays the tips `paid_by` says it pays (the earliest standing
    payout of any drawer that pays each); a tip of a payment the caller holds (`tips`) and not in
    the money is outside. What a payout paid beyond the tips it pays is outside when it names a
    payment the caller does not hold (another shift's, unpriced), else it paid no tip: a payout
    to the wrong waiter, one held as not a cashier's, the second of two, or more than its tips.
    A payout's amount goes to the tips of this money it pays first, then to the outside ones, so
    what it puts outside or unmatched never passes what it paid (skeptic review round 3); what a
    short payout left unpaid of this money's tips stays in "Otras" (the server flags the short
    payout when it arrives). In centavos, each stopped at the money cap. The app's
    `payoutSplit`."""
    outside = unmatched = 0
    for m in payouts:
        mine = [i for i in dict.fromkeys(m.covers_payment_ids or ()) if paid_by.get(i) == m.id]
        inside = min(m.amount, sum(tips[i] for i in mine if i in tips and i in in_money))
        away = min(m.amount - inside, sum(tips[i] for i in mine if i in tips and i not in in_money))
        rest = m.amount - inside - away
        outside += away
        if rest > 0 and any(i not in tips for i in mine):
            outside += rest
        elif rest > 0:
            unmatched += rest
    return min(outside, MAX_CENTS), min(unmatched, MAX_CENTS)


def _in_review_ids(orders: Iterable[Order]) -> set[UUID]:
    """The ids of the `qr` payments of the orders marked `device_qr_fact` (#950): a device made a
    QR fact on the order, and the mark cannot say which payment, so every `qr` payment of it is
    in review. The order's payments of other methods are what they say."""
    # TODO: #954 tell a server-made `qr` payment from a device-made one (a per-payment mark the
    # server sets; with #871's `qr` projection) so only the device-made one is in review
    return {
        pay.id
        for o in orders
        if SyncFlag.device_qr_fact in o.flags
        for pay in o.payments
        if pay.method is PaymentMethod.qr
    }


def _qr_in_review(
    orders: Iterable[Order], counted_all: Collection[Payment], review_ids: Collection[UUID]
) -> list[QrInReview]:
    """The payments in review that are in the shift's money, by `created_at` (#950)."""
    in_money = {pay.id for pay in counted_all}
    rows = [
        QrInReview(
            order_id=o.id, folio=o.folio, payment_id=pay.id, amount=pay.amount, tip=pay.tip,
            created_by=pay.created_by, created_at=pay.created_at, device_id=pay.device_id,
        )
        for o in orders
        for pay in o.payments
        if pay.id in review_ids and pay.id in in_money
    ]  # fmt: skip
    return sorted(rows, key=lambda r: (instant_ms(r.created_at), str(r.payment_id)))


_KIND_TURN = {
    kind: turn
    for turn, kind in enumerate(
        (
            AfterCloseKind.cancelled,
            AfterCloseKind.reopened,
            AfterCloseKind.voided,
            AfterCloseKind.refunded,
            AfterCloseKind.paid,
            AfterCloseKind.closed,
        )
    )
}


_ABOUT_AN_ORDER = frozenset(
    {AfterCloseKind.cancelled, AfterCloseKind.reopened, AfterCloseKind.voided}
)


def _counted_cash(
    rows: list[AfterClose], taken: list[Order], payments: list[Payment]
) -> list[int | None]:
    """How much of the cash this drawer counted each `after_close` row touches (#384, reviews
    rounds 2 and 3), or None: a refund of a cash payment in the drawer's money (its amount and
    tip), and a cancel, reopen or kitchen void of an order with such payments (their sum). A
    device can fake one only by adding that much cash to the expected cash, which the difference
    then shows; a card payment is not in the expected cash, so it never counts here. An order's
    cash goes only to its latest row of each kind (#418), since one order's many rows cost that
    cash once."""
    # cash a waiter has not handed over (#1449) was never in the counted drawer
    cash = {
        p.id: p.amount + p.tip
        for p in payments
        if p.method is PaymentMethod.cash and not at_table(p)
    }
    of_order = {o.id: sum(cash.get(p.id, 0) for p in o.payments) for o in taken}
    # #418: one order's many rows of a kind cost its cash once, so only its latest row of each
    # kind (by `at`, then list order) takes the order's cash; its older rows rank with the rest
    latest: dict[tuple[UUID, AfterCloseKind], int] = {}
    for i, c in enumerate(rows):
        if c.kind in _ABOUT_AN_ORDER:
            key = (c.order_id, c.kind)
            if key not in latest or rows[latest[key]].at <= c.at:
                latest[key] = i
    weights: list[int | None] = []
    for i, c in enumerate(rows):
        if c.kind is AfterCloseKind.refunded:
            weights.append(cash.get(c.payment_id) if c.payment_id is not None else None)
        elif (
            c.kind in _ABOUT_AN_ORDER
            and latest[(c.order_id, c.kind)] == i
            and of_order.get(c.order_id, 0) > 0
        ):
            weights.append(of_order[c.order_id])
        else:
            weights.append(None)
    return weights


def _turns(rows: list[AfterClose], cash: list[int | None]) -> list[tuple[bool, int, int]]:
    """Each `after_close` row's rank (#384): the rows that touch the counted cash (`cash` not
    None) before the rest; within each, the kinds take turns, the biggest row of each kind
    (cancelled, reopened, voided, refunded, paid, closed: by the counted cash it touches, else
    its `amount`), then the second biggest of each, and so on. A flood of one kind never pushes a
    row of another kind out, and hiding a row about the counted cash costs at least as much
    cash as that row touches."""

    def size(i: int) -> int:
        counted = cash[i]
        return rows[i].amount if counted is None else counted

    ranks: list[tuple[bool, int, int]] = [(False, 0, 0)] * len(rows)
    for first in (True, False):
        for kind, turn in _KIND_TURN.items():
            mine = [
                i for i, c in enumerate(rows) if c.kind is kind and (cash[i] is not None) is first
            ]
            for place, i in enumerate(sorted(mine, key=lambda i: (-size(i), i))):
                ranks[i] = (not first, place, turn)
    return ranks


def _courtesy_part(line: OrderLine) -> tuple[Decimal, int]:
    """The units a courtesy made free and what they cost: some of the line's (#1744), else all
    of it, its discount as before (a whole courtesy leaves no order discount on the line)."""
    units = courtesy_units(line.discount, line.qty)
    if units is None:
        return line.qty, line.amounts.discount
    return Decimal(units), discount_amount(line.amounts.gross, line.discount, qty=line.qty)


def _courtesies(closed: Iterable[Order]) -> list[CourtesyItem]:
    """Every courtesy of the shift's closed tickets (#847), by `at` to the millisecond, then
    the line's id: a live line whose discount is a courtesy, as `courtesies` has always counted
    them. #1744 (proposed, "cortesia-por-plato"): a courtesy on some of a line's units lists those
    units and what they cost, the courtesy's own part (`money.discount_amount`), never the
    order discount's share of the units still charged; a whole one, the line's discount as
    before."""
    rows = [
        CourtesyItem(
            order_id=o.id,
            folio=o.folio,
            table_label=o.table_label,
            line_id=line.id,
            name=line.name,
            qty=_courtesy_part(line)[0],
            amount=_courtesy_part(line)[1],
            reason_code=line.discount.reason_code,
            note=line.discount.note,
            by=line.discount.by,
            authorized_by=line.discount.authorized_by,
            at=line.discount.at,
        )
        for o in closed
        for line in o.lines
        if line.void is None
        and line.superseded_by is None
        and line.discount is not None
        and line.discount.kind is DiscountKind.courtesy
    ]
    return sorted(rows, key=lambda c: (instant_ms(c.at), str(c.line_id)))


def _kept[
    R: (
        StrayPayment,
        AfterClose,
        MovedSale,
        CourtesyItem,
        QrInReview,
        HandIn,
        TipPaidReversed,
        VoidItem,
        RemakeItem,
        ReversedPayment,
        DishRefund,
        DiscountItem,
        ChangeFix,
        Walkout,
    )
](rows: list[R], ranks: Sequence[Any]) -> list[R]:
    """At most `SHIFT_REPORT_LIST_MAX` of `rows` (#384): the smallest `ranks` (row i's is
    `ranks[i]`; the list's own order breaks a tie), listed in the list's own order. A device
    sets every row's time, so the cap never keeps by time alone."""
    if len(rows) <= SHIFT_REPORT_LIST_MAX:
        return rows
    order = sorted(range(len(rows)), key=lambda i: (ranks[i], i))
    return [rows[i] for i in sorted(order[:SHIFT_REPORT_LIST_MAX])]


def _omitted(
    rows: list[StrayPayment]
    | list[AfterClose]
    | list[MovedSale]
    | list[CourtesyItem]
    | list[QrInReview]
    | list[HandIn]
    | list[TipPaidReversed]
    | list[VoidItem]
    | list[RemakeItem]
    | list[ReversedPayment]
    | list[DishRefund]
    | list[DiscountItem]
    | list[ChangeFix]
    | list[Walkout],
) -> int:
    """How many rows past `SHIFT_REPORT_LIST_MAX` a list leaves out (#384)."""
    return max(0, len(rows) - SHIFT_REPORT_LIST_MAX)
