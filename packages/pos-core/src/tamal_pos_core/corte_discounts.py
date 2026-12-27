"""#1800 (proposed, recommended default "descuentos-en-corte"): the corte's discounts, one row each.

`ShiftReport.discounts` is every discount of the shift's closed tickets: the dishes' courtesies
(`courtesy_items`, `courtesies`) and the rest, listed here (`discount_items`): a percent or amount
off a live line, and the discount of the whole bill. A line's row is its own part
(`money.discount_amount` of its gross, money rule 4); the bill's is what it shared out over the
live lines, their `amounts.discount` less their own parts, so the rows and the courtesies add up
to `discounts` to the centavo. `reason_totals` sums every row by reason, listed or not.

Read from the documents alone (a discount is a fact of the order and its lines), so any order of
arrival ends the same. The tablet's twin is `apps/app/src/local/corteDiscounts.ts`; the shared
corte vectors keep the two equal. Pure: no clock, no database.
"""

from collections.abc import Iterable, Sequence
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.money import counts, discount_amount
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import (
    CourtesyItem,
    DiscountItem,
    DiscountKind,
    Order,
    OrderLine,
    ReasonTotal,
)


def own_part(line: OrderLine) -> int:
    """What a line's own discount takes off it (the totals engine's own part), 0 with none."""
    return discount_amount(line.amounts.gross, line.discount, qty=line.qty)


def discount_items(closed: Iterable[Order]) -> list[DiscountItem]:
    """Each discount of `closed` that is not a dish's courtesy, by `at` to the millisecond, then
    the order's id, then the line's (the whole bill's first)."""
    # TODO: #1692 mark a discount whose manager proof the server flagged, not only its name
    rows: list[DiscountItem] = []
    for order in closed:
        live = [line for line in order.lines if counts(line)]
        for line in live:
            off = line.discount
            if off is None or off.kind is DiscountKind.courtesy:
                continue
            rows.append(
                DiscountItem(
                    order_id=order.id, folio=order.folio, table_label=order.table_label,
                    line_id=line.id, name=line.name, kind=off.kind, percent=off.percent,
                    amount=own_part(line), reason_code=off.reason_code, note=off.note,
                    by=off.by, authorized_by=off.authorized_by, at=off.at,
                )
            )  # fmt: skip
        whole = order.discount
        if whole is None:
            continue
        shared = sum(line.amounts.discount - own_part(line) for line in live)
        rows.append(
            DiscountItem(
                order_id=order.id, folio=order.folio, table_label=order.table_label,
                kind=whole.kind, percent=whole.percent, amount=min(MAX_CENTS, max(0, shared)),
                reason_code=whole.reason_code, note=whole.note, by=whole.by,
                authorized_by=whole.authorized_by, at=whole.at,
            )
        )  # fmt: skip
    return sorted(
        rows,
        key=lambda d: (
            instant_ms(d.at),
            str(d.order_id),
            "" if d.line_id is None else str(d.line_id),
        ),
    )


def discount_people(orders: Iterable[Order]) -> set[UUID]:
    """Who gave and who allowed each discount and courtesy of `orders`, a line's or the whole
    bill's, so the server can name everyone the corte's lists may name (`staff_names`)."""
    people: set[UUID] = set()
    for order in orders:
        for off in [order.discount, *(line.discount for line in order.lines)]:
            if off is not None:
                people.add(off.by)
                if off.authorized_by is not None:
                    people.add(off.authorized_by)
    return people


def reason_totals(rows: Sequence[DiscountItem] | Sequence[CourtesyItem]) -> list[ReasonTotal]:
    """Every row summed by reason (each sum within the cap), the biggest first, then the code."""
    counted: dict[str, tuple[int, int]] = {}
    for row in rows:
        count, amount = counted.get(row.reason_code, (0, 0))
        counted[row.reason_code] = (count + 1, min(MAX_CENTS, amount + row.amount))
    return [
        ReasonTotal(reason_code=code, count=count, amount=amount)
        for code, (count, amount) in sorted(counted.items(), key=lambda kv: (-kv[1][1], kv[0]))
    ]
