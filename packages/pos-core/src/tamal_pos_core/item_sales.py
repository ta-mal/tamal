"""#1859 (proposed, recommended default "mas-vendido"; waiter loop r59): a business day's dishes
(`GET /v1/reports/sales`, `group_by` `item`; "Lo más vendido hoy" on a manager's "Ventas de
hoy"), from the closed bills `day_sales` counts as sales.

- **Units**: of each line that counts (not voided, not replaced), the units paid for: none when a
  courtesy freed the whole line or the whole bill or the bill was left at $0.00, `qty` less the
  units a courtesy freed (`Discount.qty`, #1744) otherwise, less the units a dish refund gave
  back. As the corte counts them: voids and courtesies out.
- **Money**: each line's `amounts.net` (its price with IVA, less its own discount and its share
  of the bill's), less what a refund gave back of it: what the rule's ledger says the refunds
  took of each line (`dish_refund.ledger`, the parts of one "Devolver toda la cuenta" once,
  #1851), at the rule's share (`dish_refund.unit_share`). One that went over took no dish (the
  money went, the corte lists it), as the rule says. On a bill a guest left without paying
  (#1994, a counted walkout), its walkout amount comes off its dishes' money in proportion; their
  units stay (the dishes were cooked).
- **The total**: the rows' money plus `refunded` is the bills' sales (`walkout.sale_total`: the
  `totals.total` less any walkout), `day_sales`'s total (the corte's net sales), to the centavo,
  while no sum reaches the cap.

A row per dish (`menu_item_id`, labelled with the name its latest line was sold under) with
units or money left. Most units first, then the most money, then the name and the id. Pure.
"""

import datetime as dt
from collections.abc import Iterable
from decimal import Decimal
from uuid import UUID

from tamal_contracts.finance import SalesRow
from tamal_contracts.money import counts, courtesy_units, round_half_up
from tamal_contracts.pos import DiscountKind, Order, OrderLine
from tamal_pos_core.dish_refund import LineFact, ledger, unit_share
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


def by_item(closed: Iterable[Order]) -> tuple[list[SalesRow], int]:
    """The rows of the closed bills `closed` (sales, see the module), and what dish refunds gave
    back of them."""
    units: dict[UUID, Decimal] = {}
    money: dict[UUID, list[int]] = {}
    names: dict[UUID, tuple[dt.datetime, str, str]] = {}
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
            item = line.menu_item_id
            units[item] = units.get(item, Decimal(0)) + max(
                Decimal(0), _paid_units(order, line) - gone
            )
            money.setdefault(item, []).append(kept[line.id])
            latest = (line.created_at, str(line.id), line.name)
            if item not in names or latest[:2] > names[item][:2]:
                names[item] = latest
    rows = [
        SalesRow(
            key=str(item),
            label=names[item][2],
            units=min(units[item], MAX_UNITS),
            net_sales=capped(money[item]),
            discounts=0,
            voids_count=0,
            voids_amount=0,
        )
        for item in units
        if units[item] > 0 or sum(money[item]) > 0
    ]
    rows.sort(key=lambda r: (-(r.units or 0), -r.net_sales, r.label, r.key))
    return rows, capped(refunded)
