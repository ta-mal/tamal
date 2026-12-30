"""#1859 (proposed, recommended default "mas-vendido"; waiter loop r59): a business day's dishes
(`GET /v1/reports/sales`, `group_by` `item`; "Lo más vendido hoy" on a manager's "Ventas de
hoy"), from the closed bills `day_sales` counts as sales.

TM-2237: Reportes passes the refunds selected by `day_refunds`. Each row keeps sales and
refunds separately. Units left stop at zero, and a refund alone still gets a row. A refund
over the rule has no reliable dish and goes under "Sin platillo".

Without that list the installed tablet keeps the original ranking below.

- **Units**: of each line that counts (not voided, not replaced), the units paid for: none when a
  courtesy freed the whole line or the whole bill or the bill was left at $0.00, `qty` less the
  units a courtesy freed (`Discount.qty`, #1744) otherwise, less the units a dish refund gave
  back. As the corte counts them: voids and courtesies out.
- **Money**: each line's `amounts.net` (its price with IVA, less its own discount and its share
  of the bill's), less what a refund gave back of it: what the rule's ledger says the refunds
  took of each line (`dish_refund.ledger`, the parts of one "Devolver toda la cuenta" once,
  #1851), at the rule's share (`dish_refund.unit_share`). One that went over took no dish (the
  money went, the corte lists it), as the rule says.
- **The total**: the rows' money plus `refunded` is the bills' `totals.total`, `day_sales`'s
  total (the corte's net sales), to the centavo, while no sum reaches the cap.

A row per dish (`menu_item_id`, labelled with the name its latest line was sold under) with
units or money left. Most units first, then the most money, then the name and the id. Pure.
"""

import datetime as dt
from collections import Counter
from collections.abc import Iterable
from decimal import Decimal
from typing import TYPE_CHECKING
from uuid import UUID

from tamal_contracts.finance import SalesRow
from tamal_contracts.money import counts, courtesy_units
from tamal_contracts.pos import DiscountKind, Order, OrderLine
from tamal_pos_core.dish_refund import LineFact, ledger, unit_share
from tamal_pos_core.money_cap import capped

if TYPE_CHECKING:
    from tamal_pos_core.day_sales import DayRefund

MAX_UNITS = Decimal("999999999999.999999")
"""The most a `Qty` holds: a row's units stop there (a rogue tablet's lines can sum past it)."""


def _paid_units(order: Order, line: OrderLine) -> Decimal:
    """The units of a line that counts that were paid for, before any refund."""
    if order.discount is not None and order.discount.kind is DiscountKind.courtesy:
        return Decimal(0)
    if order.totals.total == 0:  # a bill left at $0.00 (a staff meal, #1854) is no sale
        return Decimal(0)
    if line.discount is not None and line.discount.kind is DiscountKind.courtesy:
        free = courtesy_units(line.discount, line.qty)
        return Decimal(0) if free is None else line.qty - free
    return line.qty


def _refunded(order: Order) -> dict[UUID, tuple[Decimal, int]]:
    """By line: the units and the money the order's accepted dish refunds gave back."""
    facts = {
        line.id: LineFact(
            qty=line.qty,
            net=line.amounts.net,
            live=counts(line),
            free=courtesy_units(line.discount, line.qty) or 0,
        )
        for line in order.lines
    }
    # The rule's own ledger: what the refunds that did not go over took of each line, a whole-bill
    # refund's parts (#1851) once. Its units are the first ones of the line, so their money is the
    # share of the units from 0.
    back: dict[UUID, tuple[Decimal, int]] = {}
    for line_id, done in ledger(order).done.items():
        fact = facts.get(UUID(line_id))
        share = None if fact is None else unit_share(fact, Decimal(0), done)
        if share is not None:  # the rule took it: never None here
            back[UUID(line_id)] = (done, share)
    return back


def by_item(
    closed: Iterable[Order], refunds: "list[DayRefund] | None" = None
) -> tuple[list[SalesRow], int]:
    """Rows and refunds in centavos. None selects the tablet's original bill-based list."""
    units: dict[UUID, Decimal] = {}
    money: dict[UUID, list[int]] = {}
    names: dict[UUID, tuple[dt.datetime, str, str]] = {}
    refunded: list[int] = []
    for order in closed:
        back = _refunded(order) if refunds is None else {}
        refunded.extend(m for _, m in back.values())
        for line in order.lines:
            if not counts(line):
                continue
            gone, gave = back.get(line.id, (Decimal(0), 0))
            item = line.menu_item_id
            units[item] = units.get(item, Decimal(0)) + max(
                Decimal(0), _paid_units(order, line) - gone
            )
            money.setdefault(item, []).append(max(0, line.amounts.net - gave))
            latest = (line.created_at, str(line.id), line.name)
            if item not in names or latest[:2] > names[item][:2]:
                names[item] = latest
    returned: Counter[UUID] = Counter()
    unassigned = 0
    if refunds is not None:
        # Each payment of a whole-bill refund repeats the same list of dishes.
        groups: dict[tuple[UUID, UUID], list[DayRefund]] = {}
        for r in refunds:
            key = (r.order.id, r.refund.data.whole_bill_id or r.refund.event.id)
            groups.setdefault(key, []).append(r)
        paid_left: dict[tuple[UUID, UUID], Decimal] = {}
        for parts in groups.values():
            r = parts[0]
            given = sum(part.amount for part in parts)
            refunded.append(given)
            # No reliable attribution if over the rule or only some parts fall in the range.
            if r.refund.over or given != r.refund.computed:
                unassigned += given
                continue
            lines = {str(line.id): line for line in r.order.lines}
            for line_id, qty, amount in r.refund.shares:
                line = lines[line_id]
                item = line.menu_item_id
                names.setdefault(item, (line.created_at, str(line.id), line.name))
                money.setdefault(item, [])
                # A refund can name courtesy units too. Only paid units leave the count.
                key = (r.order.id, line.id)
                if key not in paid_left:
                    before = r.prior_units.get(line_id, Decimal(0))
                    paid_left[key] = max(Decimal(0), _paid_units(r.order, line) - before)
                paid = paid_left[key]
                gone = min(paid, qty)
                paid_left[key] = paid - gone
                units[item] = max(Decimal(0), units.get(item, Decimal(0)) - gone)
                returned[item] += amount
    rows = [
        SalesRow(
            key=str(item),
            label=names[item][2],
            units=min(units[item], MAX_UNITS),
            net_sales=capped(money[item]),
            dish_refunds=None if refunds is None else capped([returned[item]]),
            discounts=0,
            voids_count=0,
            voids_amount=0,
        )
        for item in units
        if units[item] > 0 or sum(money[item]) > 0 or returned[item]
    ]
    rows.sort(key=lambda r: (-(r.units or 0), -r.net_sales, r.label, r.key))
    if unassigned:
        rows.append(
            SalesRow(
                key="unassigned",
                label="Sin platillo",
                units=Decimal(0),
                net_sales=0,
                dish_refunds=capped([unassigned]),
                discounts=0,
                voids_count=0,
                voids_amount=0,
            )
        )
    return rows, capped(refunded)
