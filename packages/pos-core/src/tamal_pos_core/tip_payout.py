"""#1576 (proposed, recommended default "propina-tuya"): the cashier pays a waiter her card tips
from the drawer when she hands in her cash ("Recibir").

A payout is a `tip_payout` cash movement that names the waiter (`from_staff_id`) and the card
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

The corte lists every payout with the waiter it paid, as it lists any cash out. Pure.
"""

# TODO: #1592: flag a card refund after a payout paid its tip.
# TODO: #1609: check a payout again once its payments arrive, or in the corte (one naming only
# payments the server does not hold yet is not flagged whatever its amount).
# TODO: #1602: leave out of `waiter_at` a hand-over the server flags (a `from` that was not the
# holder then, or made by neither the holder nor a manager).

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    Order,
    OrderEventKind,
    PaymentMethod,
    SyncFlag,
)
from tamal_pos_core.context import PushContext
from tamal_pos_core.table_cash import cross_stands


def is_tip_payout(movement: CashMovement) -> bool:
    """A payout of a waiter's card tips from the drawer."""
    return movement.kind is CashMovementKind.tip_payout


def payout_stands(movement: CashMovement) -> bool:
    """Security review: a payout that pays the tips it names: not one held as not a cashier's
    (`permission_missing`, `identity_unverified`, `unknown_staff`), so a waiter's own tablet
    cannot mark tips paid. One held still took its cash from its drawer."""
    return is_tip_payout(movement) and cross_stands(movement)


def _ms(at: dt.datetime) -> dt.datetime:
    """To the millisecond, as the app's `Date.parse` reads an instant."""
    return at.replace(microsecond=at.microsecond // 1000 * 1000)


def _staff(value: object) -> UUID | None:
    """An id as the app compares it: the canonical lowercase spelling only (the app compares the
    text), so any other is nobody on both sides."""
    if not isinstance(value, str):
        return None
    try:
        staff = UUID(value)
    except ValueError:
        return None
    return staff if str(staff) == value else None


def waiter_at(order: Order, at: dt.datetime) -> UUID | None:
    """Who held the order at `at`: the waiter before the first hand-over (`waiter_changed`) that
    came after it, else the one the last hand-over before it named, else after the last one
    the holder the hand-overs leave (`_holder`), never `assigned_to` alone. The app's
    `waiterAt`; a `from` or `to` that is no id is nobody (None)."""
    moves = sorted(
        (
            (_ms(e.at), str(e.id), e.data.get("from"), e.data.get("to"))
            for e in order.events
            if e.kind is OrderEventKind.waiter_changed
            and isinstance(e.data.get("from"), str)
            and isinstance(e.data.get("to"), str)
        ),
        key=lambda m: (m[0], m[1]),
    )
    pairs = [(str(m[2]), str(m[3])) for m in moves]
    if not moves:
        return _holder(order, pairs)
    when = _ms(at)
    # security review: before the first hand-over the table was its `from` only when hand-overs
    # lead to her from who opened it (#1275, clocks reversed); else who opened it, as a silent
    # reassign can steer that `from`
    first = pairs[0][0]
    who: UUID | None = _staff(first) if first in _reached(order, pairs) else order.opened_by
    for (moved_at, _, _, _), (_, to) in zip(moves, pairs, strict=True):
        if moved_at > when:
            return who
        who = _staff(to)
    return _holder(order, pairs)


def _reached(order: Order, moves: list[tuple[str, str]]) -> set[str]:
    """Who opened the order and everyone hand-overs lead to from her, in any clock order."""
    seen = {str(order.opened_by)}
    grew = True
    while grew:
        grew = False
        for frm, to in moves:
            if frm in seen and to not in seen:
                seen.add(to)
                grew = True
    return seen


def _holder(order: Order, moves: list[tuple[str, str]]) -> UUID | None:
    """Who holds the order after its last hand-over, from the facts never rewritten, never from
    `assigned_to` (security review, #1591: a reassign with no hand-over, and the app's next
    hand-over `from` it, must not move a tip; #1602 flags it later): who opened the order counts
    1 and each hand-over adds 1 to its `to` and takes 1 from its `from`, so in an honest history
    the holder alone ends at 1 in any order of the events' clocks (#1275), and a clock is the
    tablet's. Else (a broken history) the last hand-over's `to` above 0, else the last `to`.
    Counted by the ids as written, as the app does; an id that is not one reads as nobody
    (None). The cost: when two offline tablets hand the same table on at once, the wrong one
    can end above 0 (#1602)."""
    held: dict[str, int] = {str(order.opened_by): 1}
    for frm, to in moves:
        held[to] = held.get(to, 0) + 1
        held[frm] = held.get(frm, 0) - 1
    above = [who for who, n in held.items() if n > 0]
    if len(above) == 1:
        return _staff(above[0])
    later = [to for _, to in moves if held[to] > 0] or [to for _, to in moves]
    return _staff(later[-1]) if later else order.opened_by


def by_payment(orders: Iterable[Order]) -> dict[UUID, Order]:
    """Each payment's order, by payment id."""
    return {pay.id: order for order in orders for pay in order.payments}


def pays(
    movement: CashMovement,
    payment_id: UUID,
    orders: Mapping[UUID, Order],
    elsewhere: Collection[UUID] = frozenset(),
) -> bool:
    """#1591: whether this payout pays the tip of `payment_id`, given each payment's order
    (`orders`, by payment id): a card payment with a tip of the waiter it names, the one who
    held the order when it was paid (`waiter_at`). Never one of another location (`elsewhere`).
    True when the order is in neither: the reader cannot tell whose it is."""
    if payment_id in elsewhere:
        return False
    order = orders.get(payment_id)
    if order is None:
        return True
    pay = next(x for x in order.payments if x.id == payment_id)
    return (
        pay.method is PaymentMethod.card
        and pay.tip > 0
        and waiter_at(order, pay.created_at) == movement.from_staff_id
    )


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
    hand-over pushed later or a silent reassign, unchecked until #1602, must not make a second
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
    a card tip of its waiter, or another location's); `tip_amount_mismatch` when its amount is
    below the tips of the payments it names the server holds, or, holding them all, is not their
    sum; `tip_paid_self` when its writer is the waiter it pays and no manager authorized it."""
    flags: set[SyncFlag] = set()
    if not is_tip_payout(movement):
        return flags
    named = set(movement.covers_payment_ids or ())
    orders, elsewhere = ctx.tip_orders, ctx.tips_elsewhere
    known = {i for i in named if i in orders or i in elsewhere}
    if any(not pays(movement, i, orders, elsewhere) for i in known):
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
