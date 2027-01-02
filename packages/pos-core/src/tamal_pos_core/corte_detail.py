"""#1686 (proposed, recommended default "corte-con-detalle"): the corte's own cases, one row each.

Its voids (`void_items`), remakes (`remake_items`) and reversed payments (`reversed_payments`)
with the dish or payment, the amount, the reason, who did it, who allowed it (the PIN holder) and
when, so a manager can ask about each one, as the corte already lists its courtesies (#847).
Each list holds exactly what its count counts: the voids of `corte_voids.counted_voids`, the
remakes of `remakes.remake_totals`, the reversed payments whose drawer is the shift's. Every row
is read from the documents alone (set-once voids, reversals and events, added by id), so any
order of arrival ends the same. The tablet's twin is `apps/app/src/local/corteDetail.ts`; the
shared corte vectors keep the two equal. Pure: no clock, no database.
"""

from collections.abc import Collection, Iterable, Mapping
from decimal import Decimal
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import (
    OffMenuItem,
    Order,
    OrderEventKind,
    Payment,
    RemakeItem,
    ReversedPayment,
    SyncFlag,
    VoidItem,
)
from tamal_pos_core.corte_voids import counted_voids
from tamal_pos_core.remakes import remade_line
from tamal_pos_core.voided_qty import change_of, voided_gross, voided_qty


def void_items(orders: Iterable[Order], known: Iterable[Order] = ()) -> list[VoidItem]:
    """Each void the corte counts among `orders` (`kitchen_voids` with the same `known`), by
    `at` to the millisecond, then the line's id."""
    rows: list[VoidItem] = []
    for order, line in counted_voids(orders, known):
        gone = line.void
        if gone is None:  # counted_voids keeps voided lines only
            continue
        # #1831: a change of extras that lowered the price takes no unit: the dish stays, whole
        taken = line.qty if change_of(order.lines, line) else voided_qty(order.lines, line)
        # TODO: #1692 mark a void whose manager proof the merge flagged, not only its name
        rows.append(
            VoidItem(
                order_id=order.id, folio=order.folio, line_id=line.id, name=line.name,
                # a partial void's units as a whole number, as the tablet writes them
                qty=line.qty if taken == line.qty else Decimal(int(taken)),
                amount=voided_gross(order.lines, line), reason_code=gone.reason_code,
                note=gone.note, was_prepared=gone.was_prepared, by=gone.by,
                authorized_by=gone.authorized_by, at=gone.at,
                # #2049: a quick void with no PIN, shown as such by who took it off; never on a
                # bill held for a missing permission (the device's mark alone says nothing)
                # TODO: #2094 list the merge's own verdict (a pos.void holder is never held)
                quick=gone.quick
                and gone.authorized_by is None
                and SyncFlag.permission_missing not in order.flags,
            )
        )  # fmt: skip
    return sorted(rows, key=lambda r: (instant_ms(r.at), str(r.line_id)))


def remake_items(orders: Iterable[Order]) -> list[RemakeItem]:
    """Each remake `remake_totals` counts among `orders` (a `line_remade` naming a sent line of
    its order still on it), by `at` to the millisecond, then the event's id. A remake that
    replaced a ticket still open in Cocina (#1673) is one remake like any other."""
    rows: list[RemakeItem] = []
    for order in orders:
        for event in order.events:
            line = remade_line(order, event)
            if line is None or line.void is not None or line.sent_at is None:
                continue
            rows.append(
                RemakeItem(
                    order_id=order.id, folio=order.folio, event_id=event.id, line_id=line.id,
                    name=line.name, qty=line.qty, reason_code=event.reason_code,
                    note=event.note, waste_cost=event.waste_cost, by=event.by,
                    authorized_by=event.authorized_by, at=event.at,
                )
            )  # fmt: skip
    return sorted(rows, key=lambda r: (instant_ms(r.at), str(r.event_id)))


def off_menu_items(orders: Iterable[Order], off_menu: Collection[UUID]) -> list[OffMenuItem]:
    """#1930 (proposed, "platillo-libre"): the dishes not on the menu (`off_menu`: the catalog's
    off-menu items) that `orders` (the shift's closed sales) sold: lines only, never a voided or
    replaced one, one row per name and unit price with the units summed and the net amount, the
    biggest amount first, then the name, then the price. The caller keeps `SHIFT_REPORT_LIST_MAX`.
    The tablet's twin is `offMenuItems` in `corteDetail.ts`."""
    if not off_menu:
        return []
    qty: dict[tuple[str, int], Decimal] = {}
    amount: dict[tuple[str, int], int] = {}
    for order in orders:
        for line in order.lines:
            if line.menu_item_id not in off_menu or line.void is not None:
                continue
            if line.superseded_by is not None:
                continue
            key = (line.name, line.price)
            qty[key] = qty.get(key, Decimal(0)) + line.qty
            amount[key] = amount.get(key, 0) + line.amounts.net
    rows = [
        OffMenuItem(name=name, price=price, qty=qty[key], amount=min(amount[key], MAX_CENTS))
        for key in qty
        for name, price in [key]
    ]
    return sorted(rows, key=lambda r: (-r.amount, r.name, r.price))


def reversed_payments(
    payments: Iterable[Payment],
    orders: Iterable[Order],
    tip_paid_to: Mapping[UUID, UUID],
) -> list[ReversedPayment]:
    """Each reversed one of `payments` (the shift's drawer's, as `shift_report` picks them) with
    its bill among `orders`, by the reversal's `at` to the millisecond, then the payment's id.
    `tip_paid_to`: the waiter a payout already paid each payment's tip (`paid_then_reversed`)."""
    bill = {pay.id: o for o in orders for pay in o.payments}
    rows: list[ReversedPayment] = []
    for pay in payments:
        gone, order = pay.reversal, bill.get(pay.id)
        if gone is None or order is None:
            continue
        rows.append(
            ReversedPayment(
                order_id=order.id, folio=order.folio, payment_id=pay.id, method=pay.method,
                amount=pay.amount, tip=pay.tip, reason_code=gone.reason_code, note=gone.note,
                charged_by=pay.created_by, by=gone.by, authorized_by=gone.authorized_by,
                tip_paid_to=tip_paid_to.get(pay.id), at=gone.at,
            )
        )  # fmt: skip
    return sorted(rows, key=lambda r: (instant_ms(r.at), str(r.payment_id)))


def case_people(orders: Iterable[Order]) -> set[UUID]:
    """Everyone a corte of `orders` may list as a case (who voided and allowed it, who asked for a
    remake, who charged, reversed and allowed a reversal), so the server reads their names once;
    a payout's waiter is read with the payouts. `shift_report` names only those its rows name."""
    found: set[UUID] = set()
    for o in orders:
        for line in o.lines:
            if line.void is not None:
                found |= {line.void.by} | _given(line.void.authorized_by)
        for event in o.events:
            if event.kind is OrderEventKind.line_remade:
                found |= {event.by} | _given(event.authorized_by)
        for pay in o.payments:
            if pay.reversal is not None:
                found |= {pay.created_by, pay.reversal.by} | _given(pay.reversal.authorized_by)
    return found


def _given(who: UUID | None) -> set[UUID]:
    return set() if who is None else {who}


def people_of(
    voids: Iterable[VoidItem], remakes: Iterable[RemakeItem], reversals: Iterable[ReversedPayment]
) -> set[UUID]:
    """Everyone the listed rows name, so the corte names them (`staff_names`)."""
    found: set[UUID] = set()
    for v in voids:
        found |= {v.by} | _given(v.authorized_by)
    for m in remakes:
        found |= {m.by} | _given(m.authorized_by)
    for r in reversals:
        found |= {r.by, r.charged_by} | _given(r.authorized_by) | _given(r.tip_paid_to)
    return found
