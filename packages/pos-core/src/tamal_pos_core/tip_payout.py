"""#1576 (proposed, recommended default "propina-tuya"): the cashier pays a waiter her card tips
from the drawer when she hands in her cash ("Recibir"). #1632 (proposed, recommended default
"como-tarjeta"): and the cash tips taken into a drawer on her table (`owed_by_drawer`). #1708
(proposed, recommended default "spei-caja"): and her transfer, voucher and "Otro" tips, as card
tips (`NOT_CASH_OWED`); "card tip" below means any of them.

A payout is a `tip_payout` cash movement that names the waiter (`from_staff_id`) and the
payments whose tips it pays (`covers_payment_ids`). It is a fact added by id and never changed:

- it leaves its own drawer like a `cash_out` (`shifts.expected_cash_of`), whatever its flags,
  since the cash went;
- a card payment's tip is paid by the earliest payout that names it, by (`created_at`, id), so
  every device and the server agree on what is still owed in any order of arrival
  (`tips_paid_of`); never by one held as not a cashier's (`payout_stands`);
- #1591 (proposed): and only by one that names the waiter who earned it (`pays`): the waiter who
  held the order when the card payment was made (`waiter_at`). A payout to anybody else pays
  nothing of it, so a cashier cannot hide a waiter's tips by paying them to someone else. Read
  from the documents alone, so it ends the same in any order of arrival; a reader that does not
  hold the order cannot tell, and reads the payout as paying (only the server's
  `duplicate_hand_in` check meets that case: a device asks only about orders it holds);
- a later payout that pays a tip another payout already paid is stored and flagged
  `duplicate_hand_in` when it arrives (`paid_twice`); #1591: payouts are matched against
  payouts only, never against receipts (`table_cash.covered_payments_of` reads receipts only);
- #1591: when it arrives and the server holds the payments it names, a payout naming one that
  is not a card tip of its waiter is flagged `tip_not_theirs`, and one whose amount is not the
  sum of their tips (or is below those it holds) `tip_amount_mismatch`; one a cashier wrote to
  herself without a manager's authorization is `tip_paid_self` (`payout_flags`). None refuses
  it: the cash went.

The corte lists every payout with the waiter it paid, as it lists any cash out. #1592 (proposed,
recommended default "pagada-sin-ganar"): a payment reversed or refunded after a payout paid its
tip, or before it, keeps that tip paid (never owed again, never taken back by itself); the
corte of the payment's drawer lists it as paid but no longer earned (`paid_then_reversed`), for
a manager to decide. Pure.
"""

# TODO: #1609: check a payout again once its payments arrive, or in the corte (one naming only
# payments the server does not hold yet is not flagged whatever its amount).

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from typing import Final
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    Order,
    OrderEventKind,
    Payment,
    PaymentMethod,
    SyncFlag,
    TipPaidReversed,
)
from tamal_pos_core.context import PushContext
from tamal_pos_core.dish_refund import tip_refunded_at
from tamal_pos_core.hand_overs import canonical_staff as _staff
from tamal_pos_core.hand_overs import tip_in_doubt
from tamal_pos_core.hand_overs import waiter_at as waiter_at  # #1602: the rule is `hand_overs`
from tamal_pos_core.line_origins import table_when
from tamal_pos_core.table_cash import at_table, cross_stands


def is_tip_payout(movement: CashMovement) -> bool:
    """A payout of a waiter's card tips from the drawer."""
    return movement.kind is CashMovementKind.tip_payout


def payout_stands(movement: CashMovement) -> bool:
    """Security review: a payout that pays the tips it names: not one held as not a cashier's
    (`permission_missing`, `identity_unverified`, `unknown_staff`), so a waiter's own tablet
    cannot mark tips paid. One held still took its cash from its drawer."""
    return is_tip_payout(movement) and cross_stands(movement)


def payout_corrections(cash_movements: Iterable[CashMovement]) -> frozenset[UUID]:
    """#1758 (proposed, recommended default "pago-sin-corregir"): the corrections among
    `cash_movements` (a shift's own, as every corte and tablet holds them) that point at a tip
    payout among them, directly or through other corrections (the tablet corrects no correction
    either), and any correction the server marked `tip_amount_mismatch` when it arrived
    (`corrects_a_payout`: it held the payout, in whatever shift). A payout is never corrected
    (the tablet never offers it): such a correction is stored, flagged, and changes nothing in
    the drawer (`shifts.expected_cash_of`), so a payout's effect stays its own amount, never
    below zero nor past what it paid. Read from the documents alone (the mark travels with the
    correction), so it ends the same in any order of arrival and on every reader. The app's
    `payoutCorrections`."""
    # TODO: #1760 a correction in another drawer that arrives before its payout is not marked
    # and still counts in its own drawer; a chained one whose middle link arrived first is not
    # marked.
    by_id = {m.id: m for m in cash_movements}
    known: dict[UUID, bool] = {}
    for start in by_id.values():
        path: set[UUID] = set()
        at: CashMovement | None = start
        answer = False
        while at is not None and at.kind is CashMovementKind.correction:
            if at.id in known:
                answer = known[at.id]
                break
            if at.id in path:  # a loop of forged corrections reaches no payout
                break
            path.add(at.id)
            if SyncFlag.tip_amount_mismatch in (at.flags or ()):
                answer = True
                break
            at = by_id.get(at.corrects_id) if at.corrects_id is not None else None
            if at is not None and is_tip_payout(at):
                answer = True
                break
        known.update(dict.fromkeys(path, answer))
    return frozenset(i for i, fixes in known.items() if fixes)


def corrects_a_payout(movement: CashMovement, target: CashMovement | None) -> bool:
    """#1758: a correction whose target, as the server holds it when it arrives, is a tip payout,
    or a correction already flagged for one: flagged `tip_amount_mismatch` (it would change what
    the payout paid). One whose target the server does not hold yet is a manager's
    (`flags.flags_of_cash_movement`, #1524)."""
    if movement.kind is not CashMovementKind.correction or target is None:
        return False
    if target.id != movement.corrects_id:
        return False
    return is_tip_payout(target) or (
        target.kind is CashMovementKind.correction
        and SyncFlag.tip_amount_mismatch in (target.flags or ())
    )


def by_payment(orders: Iterable[Order]) -> dict[UUID, Order]:
    """Each payment's order, by payment id."""
    return {pay.id: order for order in orders for pay in order.payments}


NOT_CASH_OWED: Final = frozenset(
    {PaymentMethod.card, PaymentMethod.transfer, PaymentMethod.voucher, PaymentMethod.other}
)
"""#1708 (proposed, recommended default "spei-caja"): the methods whose tip the drawer owes like a
card tip (#1576): the restaurant holds the money (in its bank, or with the voucher's issuer) and
the drawer pays it to the waiter in cash. The app's `NOT_CASH_OWED`."""
# TODO: #1711 list the payouts of voucher and "Otro" tips on the corte for review (no settlement
# to check them against).
# TODO: #871 decide whether a QR tip is owed by the drawer like a card tip before any location
# turns QR on (a QR payment can wait in review, `device_qr_fact`).


def owed_by_drawer(pay: Payment, order: Order) -> bool:
    """A tip the drawer owes the waiter who held the table when it was paid (`waiter_at`): a card
    tip (#1576), and (#1708, proposed, "spei-caja") a transfer, voucher or "Otro" one
    (`NOT_CASH_OWED`), or (#1632, proposed, recommended default "como-tarjeta") a cash tip taken
    into a drawer (not `at_table`) on a table (`table_id`) by someone other than that waiter. A
    cash tip she took at the table is in her hand (#1576), and so is one she rang into a drawer
    herself; a counter or takeout sale's stays in the drawer (skeptic review round 1, proposed):
    owed by nobody. Whether the payment stands is the caller's (a reversed one is owed by
    nobody)."""
    if pay.tip <= 0:
        return False
    if pay.method in NOT_CASH_OWED:
        return True
    # #1693: the table the order had when it was paid, not now: a bar tab seated after its tip
    # (no PIN) must not turn the drawer's tip into a waiter's, nor "Deshacer" turn it back.
    # TODO: #1643 decide a waiter's named order with no table (#1246).
    # TODO: #1702 ignore a back-dated or unproven `table_changed` here, as hand-overs do.
    return (
        pay.method is PaymentMethod.cash
        and table_when(order, pay.created_at) is not None
        and not at_table(pay)
        and waiter_at(order, pay.created_at) != pay.created_by
    )


def pays(
    movement: CashMovement,
    payment_id: UUID,
    orders: Mapping[UUID, Order],
    elsewhere: Collection[UUID] = frozenset(),
) -> bool:
    """#1591: whether this payout pays the tip of `payment_id`, given each payment's order
    (`orders`, by payment id): a tip the drawer owes (`owed_by_drawer`: a card tip, or #1632 a
    cash tip taken into a drawer) of the waiter it names, the one who held the order when it was
    paid (`waiter_at`). Never one of another location (`elsewhere`). True when the order is in
    neither: the reader cannot tell whose it is. A reversed payment is not checked here: what
    is owed skips it (`tips_owed_of`) and a payout naming one is flagged (`payout_flags`)."""
    if payment_id in elsewhere:
        return False
    order = orders.get(payment_id)
    if order is None:
        return True
    pay = next(x for x in order.payments if x.id == payment_id)
    return owed_by_drawer(pay, order) and waiter_at(order, pay.created_at) == movement.from_staff_id


def tips_owed_of(
    payments: Iterable[Payment], orders: Iterable[Order], cash_movements: Iterable[CashMovement]
) -> int:
    """#1632 (proposed): of `payments`, the tips the drawer owes a waiter (`owed_by_drawer`, the
    payment standing, a waiter holding the table when it was paid) that no standing payout paid
    (`tips_paid_of`, read from `orders` and every payout in `cash_movements`, whatever drawer
    paid it). In centavos, uncapped. The corte's `tips_owed_to_waiters`; the app's
    `tipsOwedOfPayments`."""
    by = by_payment(orders)
    paid = _tips_paid(cash_movements, None, by, frozenset())
    owed = 0
    for pay in payments:
        order = by.get(pay.id)
        if order is None or pay.reversal is not None or pay.id in paid:
            continue
        # #1679 (proposed): a tip a dish refund gave back to the guest is owed to nobody
        if tip_refunded_at(order, pay.id) is not None:
            continue
        if owed_by_drawer(pay, order) and waiter_at(order, pay.created_at) is not None:
            owed += pay.tip
    return owed


def paid_then_reversed(
    payments: Iterable[Payment], orders: Iterable[Order], cash_movements: Iterable[CashMovement]
) -> list[TipPaidReversed]:
    """#1592 (proposed, recommended default "pagada-sin-ganar"): of `payments`, each reversed or
    refunded one whose tip a standing payout paid (`tips_paid_of`, read from `orders` and every
    payout in `cash_movements`, whatever drawer paid it), with the waiter and the payout, by
    (`reversal.at`, id). Read from the payment's set-once reversal and the payouts, both added by
    id, so a refund that arrives before or after the payout ends the same. The tip stays paid:
    `tips_owed_of` skips a reversed payment, and no payout is undone. The corte's
    `tips_paid_reversed_items`; the app's `paidThenReversed`."""
    by = by_payment(orders)
    moves = {m.id: m for m in cash_movements if is_tip_payout(m)}
    paid = _tips_paid(moves.values(), None, by, frozenset())
    rows: list[TipPaidReversed] = []
    for pay in payments:
        order, payout_id = by.get(pay.id), paid.get(pay.id)
        if order is None or payout_id is None:
            continue
        # #1679 (proposed): a tip a dish refund gave back after (or before) its payout too
        back = pay.reversal.at if pay.reversal is not None else tip_refunded_at(order, pay.id)
        if back is None:
            continue
        staff = moves[payout_id].from_staff_id
        if staff is None:  # the contract requires it on a payout
            continue
        rows.append(
            TipPaidReversed(
                order_id=order.id,
                folio=order.folio,
                payment_id=pay.id,
                method=pay.method,
                tip=pay.tip,
                staff_id=staff,
                payout_id=payout_id,
                reversed_at=back,
            )
        )
    # skeptic review round 1: to the millisecond, as the tablet reads an instant (`Date.parse`)
    return sorted(rows, key=lambda r: (_to_ms(r.reversed_at), str(r.payment_id)))


def _to_ms(at: dt.datetime) -> dt.datetime:
    return at.replace(microsecond=at.microsecond // 1000 * 1000)


def _tips_paid(
    cash_movements: Iterable[CashMovement],
    staff_id: UUID | None,
    orders: Mapping[UUID, Order],
    elsewhere: Collection[UUID],
) -> dict[UUID, UUID]:
    got: dict[UUID, UUID] = {}
    payouts = [
        m
        for m in cash_movements
        if payout_stands(m) and (staff_id is None or m.from_staff_id == staff_id)
    ]
    for m in sorted(payouts, key=lambda m: (m.created_at, str(m.id))):
        for i in m.covers_payment_ids or ():
            if i not in got and pays(m, i, orders, elsewhere):
                got[i] = m.id
    return got


def tips_paid_of(
    cash_movements: Iterable[CashMovement],
    staff_id: UUID | None = None,
    *,
    orders: Iterable[Order] = (),
    elsewhere: Collection[UUID] = frozenset(),
) -> dict[UUID, UUID]:
    """By card payment id, the payout that paid its tip: the earliest standing one that names it
    and pays it (`pays`: #1591, to the waiter who earned it, read from `orders`), by
    (`created_at`, id); given `staff_id`, only payouts to that waiter (what her "ya te las pagó"
    counts). Any order of the movements ends the same. The app's `tipsPaidOf`."""
    return _tips_paid(cash_movements, staff_id, by_payment(orders), elsewhere)


def paid_twice(movement: CashMovement, ctx: PushContext) -> bool:
    """#1576, #1591: a payout that pays a tip (`pays`) another standing payout the server holds
    (`ctx.tip_payouts`) already paid: two drawers paid the same tip. The other counts for a tip
    it pays now, or one of an order its waiter ever held (`_held_by`: security review, a
    hand-over pushed later or a silent reassign (#1602 flags it) must not make a second
    payout of a paid tip look clean), never for a tip of a table its waiter never held (so a
    cashier's payout to herself never makes the honest one a second one once the order is on
    the server, unless she opened the table or rang a line on it; two payouts that both arrive
    before it are both read as paying, and the second is flagged).
    Its own id is not another payout. Receipts are not read here
    (`table_cash.covered_payments_of` is receipts only)."""
    if not is_tip_payout(movement):
        return False
    orders, elsewhere = ctx.tip_orders, ctx.tips_elsewhere
    mine = {
        i for i in set(movement.covers_payment_ids or ()) if pays(movement, i, orders, elsewhere)
    }
    for m in ctx.tip_payouts.values():
        if m.id == movement.id or not payout_stands(m):
            continue
        for i in mine.intersection(m.covers_payment_ids or ()):
            order = orders.get(i)
            if pays(m, i, orders, elsewhere) or (
                order is not None and m.from_staff_id in _held_by(order)
            ):
                return True
    return False


def _held_by(order: Order) -> set[UUID | None]:
    """Everyone who held the order at some time: `assigned_to`, each hand-over's ends, and
    from facts never rewritten, who opened it and who rang its lines (security review round 3:
    `assigned_to` can change with no hand-over, so it alone could drop the waiter who was
    paid). Not who took its payments: a cashier's payout to herself stays no payout of it."""
    ends: set[UUID | None] = {order.assigned_to, order.opened_by}
    ends |= {line.created_by for line in order.lines}
    for e in order.events:
        if e.kind is OrderEventKind.waiter_changed:
            ends |= {_staff(e.data.get("from")), _staff(e.data.get("to"))}
    return ends


def payout_flags(movement: CashMovement, ctx: PushContext) -> set[SyncFlag]:
    """#1591 (proposed): the marks a payout gets when it arrives (stored, never refused):
    `tip_not_theirs` when the server holds a payment it names that it does not pay (`pays`: not
    a tip the drawer owes its waiter, or another location's) or holds as reversed (#1632
    security review: a register not yet synced paid a tip another had undone);
    `tip_amount_mismatch` when its amount is
    below the tips of the payments it names the server holds, or, holding them all, is not their
    sum; `tip_paid_self` when its writer is the waiter it pays and no manager authorized it."""
    flags: set[SyncFlag] = set()
    if not is_tip_payout(movement):
        return flags
    named = set(movement.covers_payment_ids or ())
    orders, elsewhere = ctx.tip_orders, ctx.tips_elsewhere
    known = {i for i in named if i in orders or i in elsewhere}
    if (
        any(not pays(movement, i, orders, elsewhere) for i in known)
        or any(
            tip_in_doubt(orders[i], movement.from_staff_id, _paid_at(orders[i], i))
            for i in named
            if i in orders
        )  # #1602: or the hand-overs leave the tip in doubt
        or any(_reversed(orders[i], i) for i in named if i in orders)
    ):  # security review (#1632): or the server holds the payment as reversed
        flags.add(SyncFlag.tip_not_theirs)
    # every tip it names when the server holds them all; else it is short of those it holds
    # (security review: an id the server never holds must not hide a payout of 1 centavo)
    tips = sum(next(x.tip for x in orders[i].payments if x.id == i) for i in named if i in orders)
    # security review round 2: a named payment the push left unread (past its limits) cannot be
    # checked, so a payout naming one is flagged rather than trusted
    if named and (
        movement.amount < tips
        or (movement.amount != tips and all(i in orders for i in named))
        or not ctx.tips_unread.isdisjoint(named)
    ):
        flags.add(SyncFlag.tip_amount_mismatch)
    if movement.created_by == movement.from_staff_id and not _by_a_manager(movement, ctx):
        flags.add(SyncFlag.tip_paid_self)
    return flags


def _paid_at(order: Order, payment_id: UUID) -> dt.datetime:
    return next(x.created_at for x in order.payments if x.id == payment_id)


def _reversed(order: Order, payment_id: UUID) -> bool:
    return next(x.reversal is not None for x in order.payments if x.id == payment_id)


def _by_a_manager(movement: CashMovement, ctx: PushContext) -> bool:
    """#1591: someone else authorized it who holds `pos.reopen` (a manager's, as for a closed
    shift's cash); with no staff list, anyone else."""
    by = movement.authorized_by
    if by is None or by == movement.from_staff_id:
        return False
    return ctx.staff is None or Permission.pos_reopen in ctx.staff.get(by, ())


def payouts_of_orders(
    cash_movements: Iterable[CashMovement], orders: Iterable[Order]
) -> list[CashMovement]:
    """What a snapshot sends beside `orders` (since v0.120.0): every payout that names a payment
    of one of them, whatever shift paid it, by id. Without one paid in a shift that has closed
    since, a device would show those tips as still owed and its cashier would pay them again.
    The real API's `sync_read._TIP_PAYOUTS`."""
    ids = {pay.id for order in orders for pay in order.payments}
    return sorted(
        (m for m in cash_movements if is_tip_payout(m) and ids & set(m.covers_payment_ids or ())),
        key=lambda m: str(m.id),
    )
