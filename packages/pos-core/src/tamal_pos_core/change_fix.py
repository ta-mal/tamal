"""#1810 (proposed, recommended default "corregir-cambio", waiter loop r46): "Corregir cambio".

A cashier who gave the wrong change records, on the paid sale, the change the guest really got.
That is a `change_corrected` event (`ChangeFixData`), added by id; the payment is never
rewritten. Read from the order alone, so every device and the server give the same drawer in
any order of arrival:

- a correction counts when the server did not mark it (`OrderEvent.unproven`), its data reads,
  its payment is a cash payment of the order taken into the drawer (not a waiter's cash at the
  table), and it names the payment's own shift (#1772's rule: a correction filed for another
  drawer counts in none);
- per payment, the counted one with the latest (`at` to the millisecond, id) stands: a second
  correction replaces the first, like a fact with its own clock;
- it moves the drawer that counts the payment (`shifts.counted`) by the payment's `change`
  less the change given, and goes with the payment (a reversed payment takes it along).

The server marks a new correction it may not count (`unbacked_change_fixes`): with no manager's
PIN its person must be the one who took the payment, holding `pos.cash_movement`, and the
server must not hold the payment's shift closed when the correction first arrives (the
server's own record, never the tablet's clock). Otherwise its `authorized_by` must hold
`pos.reopen`. A marked one is stored, flags the order `permission_missing`, and counts nowhere.
"""

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from uuid import UUID

from pydantic import ValidationError

from tamal_contracts.permissions import Permission
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import (
    ChangeFix,
    ChangeFixData,
    Order,
    OrderEvent,
    OrderEventKind,
    Payment,
    PaymentMethod,
)

FIX_REASON = "change_fix"
"""The `reason_code` the app writes on a `change_corrected` event (stored as sent either way)."""


def fix_data(event: OrderEvent) -> ChangeFixData | None:
    """What a `change_corrected` event says, or None: another kind, or data the contract does
    not read. Ids only in their canonical spelling, as the app compares the strings."""
    if event.kind is not OrderEventKind.change_corrected:
        return None
    try:
        data = ChangeFixData.model_validate(event.data)
    except ValidationError:
        return None
    raw = event.data
    if raw.get("payment_id") != str(data.payment_id) or raw.get("shift_id") != str(data.shift_id):
        return None
    if not isinstance(raw.get("change_given"), int) or isinstance(raw.get("change_given"), bool):
        return None
    return data


def fix_shift_ids(orders: Iterable[Order]) -> set[UUID]:
    """The drawers (`data.shift_id`) the readable corrections of `orders` name. #1810 security
    review: the server loads them before the merge, so it knows which it holds closed even when
    the push leaves out the payments it already stores (a correction counts only when it names
    its payment's own shift)."""
    return {
        data.shift_id
        for order in orders
        for event in order.events
        if (data := fix_data(event)) is not None
    }


def fixable(payment: Payment) -> bool:
    """A payment whose change can be corrected: cash into the drawer."""
    return payment.method is PaymentMethod.cash and not payment.at_table


@dataclass(frozen=True, slots=True)
class Fix:
    event: OrderEvent
    data: ChangeFixData
    payment: Payment

    @property
    def difference(self) -> int:
        """What the drawer holds more than the payment says (below 0: less)."""
        return (self.payment.change or 0) - self.data.change_given


def _aimed(order: Order) -> list[Fix]:
    """The corrections of `order` whose data reads and that name a fixable payment of it in its
    own shift, marked or not."""
    payments = {payment.id: payment for payment in order.payments}
    found: list[Fix] = []
    for event in order.events:
        data = fix_data(event)
        if data is None:
            continue
        payment = payments.get(data.payment_id)
        if payment is None or not fixable(payment) or data.shift_id != payment.shift_id:
            continue
        found.append(Fix(event, data, payment))
    return found


def _key(fix: Fix) -> tuple[int, str]:
    return (instant_ms(fix.event.at), str(fix.event.id))


def standing_fixes(order: Order) -> dict[UUID, Fix]:
    """By payment id, the correction that counts (the latest of the unmarked ones)."""
    standing: dict[UUID, Fix] = {}
    for fix in _aimed(order):
        if fix.event.unproven:
            continue
        held = standing.get(fix.payment.id)
        if held is None or _key(fix) > _key(held):
            standing[fix.payment.id] = fix
    return standing


def change_fixed(order: Order, payment: Payment) -> int:
    """What the counted correction of `payment` (on `order`) adds to its drawer; 0 with none."""
    fix = standing_fixes(order).get(payment.id)
    return 0 if fix is None else fix.difference


def drawer_change_fixed(orders: Iterable[Order], counted: Collection[UUID]) -> int:
    """What the counted corrections of the payments in `counted` (a drawer's counted cash
    payments, `shifts.counted_payments_of`) add to that drawer."""
    return sum(
        fix.difference
        for order in orders
        for pay_id, fix in standing_fixes(order).items()
        if pay_id in counted
    )


def change_fix_rows(orders: Iterable[Order], payments: Collection[UUID]) -> list[ChangeFix]:
    """The corte rows of the drawer that counts `payments` (`shifts.counted_payments_of`): each
    payment's standing correction, and every marked one (`counted` false, no difference); by
    (`at`, id)."""
    rows: list[ChangeFix] = []
    for order in orders:
        standing = {fix.event.id for fix in standing_fixes(order).values()}
        for fix in _aimed(order):
            if fix.payment.id not in payments:
                continue
            if fix.event.id not in standing and not fix.event.unproven:
                continue  # replaced by a later correction
            counted = not fix.event.unproven
            rows.append(
                ChangeFix(
                    order_id=order.id,
                    folio=order.folio,
                    event_id=fix.event.id,
                    payment_id=fix.payment.id,
                    change=fix.payment.change or 0,
                    change_given=fix.data.change_given,
                    difference=fix.difference if counted else 0,
                    by=fix.event.by,
                    authorized_by=fix.event.authorized_by,
                    at=fix.event.at,
                    counted=counted,
                )
            )
    return sorted(rows, key=lambda r: (instant_ms(r.at), str(r.event_id)))


# TODO: #1820 a correction with no PIN that says more change than was handed over needs a manager.
# TODO: #1826 count a cashier's correction made offline before the close that syncs after it.
def unbacked_change_fixes(
    stored: Order | None,
    merged: Order,
    staff: Mapping[UUID, Collection[Permission]] | None,
    closed_shifts: Collection[UUID],
) -> frozenset[UUID]:
    """The new `change_corrected` events of `merged` the server may not count, as they arrive:
    no manager (`authorized_by` with `pos.reopen` in `staff`) and either its `by` is not the
    payment's taker holding `pos.cash_movement`, or the server held the payment's shift closed
    before this push (`closed_shifts`, the server's record). One whose data does not read or
    names no payment of the order is marked too. None when the staff is not known, as every
    permission check."""
    if staff is None:
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()
    payments = {payment.id: payment for payment in merged.payments}
    marked: set[UUID] = set()
    for event in merged.events:
        if event.kind is not OrderEventKind.change_corrected or event.id in held:
            continue
        authorizer = event.authorized_by
        if authorizer is not None and Permission.pos_reopen in staff.get(authorizer, ()):
            continue
        data = fix_data(event)
        payment = payments.get(data.payment_id) if data is not None else None
        if (
            payment is None
            or event.by != payment.created_by
            or Permission.pos_cash_movement not in staff.get(event.by, ())
            or payment.shift_id in closed_shifts
        ):
            marked.add(event.id)
    return frozenset(marked)


def marked_fixes(order: Order) -> bool:
    """The order holds a correction the server marked: `permission_missing` while it does."""
    return any(
        event.kind is OrderEventKind.change_corrected and event.unproven for event in order.events
    )
