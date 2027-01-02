"""#1859 (proposed, recommended default "mas-vendido"; waiter loop r59): a business day's dishes
(`GET /v1/reports/sales`, `group_by` `item`; "Lo más vendido hoy" on a manager's "Ventas de
hoy"), from the closed bills `day_sales` counts as sales.

TM-2237: Reportes passes the refunds selected by `day_refunds`. Each row keeps sales and
refunds separately. Only refunds of sales in the period reduce paid units.
A refund alone still gets a row. A refund
over the rule has no reliable dish and goes under "Sin platillo". A counted walkout (#1994) comes
off its dishes' money there too, as below.

The installed tablet keeps the original ranking below.

- **Units**: of each line that counts (not voided, not replaced), the units paid for: none when a
  courtesy freed the whole line or the whole bill or the bill was left at $0.00, `qty` less the
  units a courtesy freed (`Discount.qty`, #1744) otherwise, less the units a dish refund gave
  back. As the corte counts them: voids and courtesies out.
- **Money**: each line's `amounts.net` (its price with IVA, less its own discount and its share
  of the bill's), less what a refund gave back of it: what the rule's ledger says the refunds
  took of each line (`dish_refund.ledger`, the parts of one "Devolver toda la cuenta" once,
  #1851), at the rule's share (`dish_refund.unit_share`). One that went over took no dish (the
  money went, the corte lists it), as the rule says, except one over only because it names a
  unit a courtesy freed (#1750): it took the units paid for it covers. On a bill a guest left
  without paying (#1994, a counted walkout), its walkout amount comes off its dishes' money in
  proportion; their units stay (the dishes were cooked).
- **The total**: the rows' money plus `refunded` is the bills' sales (`walkout.sale_total`: the
  `totals.total` less any walkout), `day_sales`'s total (the corte's net sales), to the centavo,
  while no sum reaches the cap.

A row per dish (`menu_item_id`, labelled with the name its latest line was sold under) with
units or money left. Most units first, then the most money, then the name and the id. Pure.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

from tamal_contracts.finance import SalesRow
from tamal_contracts.money import counts, courtesy_units, round_half_up
from tamal_contracts.pos import DiscountKind, Order, OrderLine
from tamal_pos_core.dish_refund import DayRefund, LineFact, ledger, unit_share
from tamal_pos_core.money_cap import capped
from tamal_pos_core.walkout import walkout_amount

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


def _less_walkout(kept: dict[UUID, int], walked: int) -> dict[UUID, int]:
    """#1994: each line's money less its share of what a guest left without paying (`walked`, a
    counted walkout's amount, `walkout.walkout_amount`), in proportion to the money: each share
    the difference of two running shares, so the shares add up to `walked` exactly (no more than
    the lines hold). The units stay: the dishes were cooked."""
    whole = sum(kept.values())
    walked = min(walked, whole)
    if walked <= 0:
        return kept
    out: dict[UUID, int] = {}
    seen = 0
    for line_id, amount in kept.items():
        before, seen = seen, seen + amount
        share = round_half_up(Decimal(walked * seen) / whole) - round_half_up(
            Decimal(walked * before) / whole
        )
        out[line_id] = amount - share
    return out


@dataclass
class _Item:
    latest: OrderLine
    units: Decimal = Decimal(0)
    money: int = 0
    refunds: int | None = None

    def add(self, line: OrderLine, units: Decimal, money: int) -> None:
        self.units += units
        self.money += money
        if (line.created_at, line.id) > (self.latest.created_at, self.latest.id):
            self.latest = line


def _rows(items: dict[UUID, _Item]) -> list[SalesRow]:
    rows = [
        SalesRow(
            key=str(key),
            label=item.latest.name,
            units=min(item.units, MAX_UNITS),
            net_sales=capped([item.money]),
            dish_refunds=None if item.refunds is None else capped([item.refunds]),
            discounts=0,
            voids_count=0,
            voids_amount=0,
        )
        for key, item in items.items()
        if item.units > 0 or item.money > 0 or item.refunds
    ]
    rows.sort(key=lambda r: (-(r.units or 0), -r.net_sales, r.label, r.key))
    return rows


def tablet_items(closed: Iterable[Order]) -> tuple[list[SalesRow], int]:
    """Rank what remains on these bills after their accepted refunds, regardless of date."""
    items: dict[UUID, _Item] = {}
    refunded: list[int] = []
    for order in closed:
        back = _refunded(order)
        refunded.extend(m for _, m in back.values())
        kept = {
            line.id: max(0, line.amounts.net - back.get(line.id, (Decimal(0), 0))[1])
            for line in order.lines
            if counts(line)
        }
        kept = _less_walkout(kept, walkout_amount(order))
        for line in order.lines:
            if not counts(line):
                continue
            gone, _ = back.get(line.id, (Decimal(0), 0))
            # TODO: #1937 lines of the off-menu item (#1930) all land on one row named after the
            # newest typed dish; split them by name and price, as the corte does, once it is marked.
            item = items.setdefault(line.menu_item_id, _Item(line))
            item.add(line, max(Decimal(0), _paid_units(order, line) - gone), kept[line.id])
    return _rows(items), capped(refunded)


def items_by_refund_date(closed: Iterable[Order], refunds: Iterable[DayRefund]) -> list[SalesRow]:
    """Report the period's sales and refunds separately, including returns of older sales."""
    items: dict[UUID, _Item] = {}
    paid_left: dict[tuple[UUID, UUID], Decimal] = {}
    for order in closed:
        # #1994: a counted walkout comes off the dishes' money here too, so the rows' sales add
        # up to `day_sales`'s total (`walkout.sale_total`)
        kept = _less_walkout(
            {line.id: line.amounts.net for line in order.lines if counts(line)},
            walkout_amount(order),
        )
        for line in order.lines:
            if counts(line):
                item = items.setdefault(line.menu_item_id, _Item(line, refunds=0))
                paid = _paid_units(order, line)
                paid_left[order.id, line.id] = paid
                item.add(line, paid, kept[line.id])

    unassigned = 0
    # Each payment of a whole-bill refund repeats the same list of dishes.
    groups: dict[tuple[UUID, UUID], list[DayRefund]] = {}
    for r in refunds:
        key = (r.order.id, r.refund.data.whole_bill_id or r.refund.event.id)
        groups.setdefault(key, []).append(r)
    for parts in groups.values():
        r = parts[0]
        given = sum(part.amount for part in parts)
        # No reliable attribution if over the rule or only some parts fall in the range.
        # TODO: #1785 one over only because it names a unit a courtesy freed (#1750) took its
        # paid units (`ledger.done`, as `tablet_items` counts them); here they stay sold.
        if r.refund.over or given != r.refund.computed:
            unassigned += given
            continue
        lines = {str(line.id): line for line in r.order.lines}
        for line_id, qty, amount in r.refund.shares:
            line = lines[line_id]
            item = items.setdefault(line.menu_item_id, _Item(line, refunds=0))
            # Earlier bills contributed no units here. Courtesy units never count.
            key = (r.order.id, line.id)
            if key in paid_left:
                gone = min(paid_left[key], qty)
                paid_left[key] -= gone
                item.units -= gone
            item.refunds = (item.refunds or 0) + amount
    rows = _rows(items)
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
    return rows
