"""#1309: how many units a void took, and what they cost.

A line is never rewritten, so voiding some of the units of a sent line voids the whole line and
adds a line of the units that stay (contract 5.3 rule 2: no `replaces_line_id`). That line is
found by what it shares with the voided one: made at the instant of the void, by the person who
voided, the same dish, sent at the same instant and in the same round. The units a void took
are the voided line's quantity less the quantity of that line. A weight (not whole units) is
voided whole. The tablet does the same (`voidedQty`, `voidedGross` in `orderDocs.ts`); the
shared corte vectors keep the two equal.
"""

from collections.abc import Sequence
from decimal import Decimal

from tamal_contracts.money import line_gross
from tamal_contracts.pos import OrderLine


def _whole(qty: Decimal) -> Decimal | None:
    return qty if qty == qty.to_integral_value() else None


# `_BY_DAY` (apps/api, v1/sales_report.py) repeats this rule in SQL: change both.
def remainder_of(lines: Sequence[OrderLine], voided: OrderLine) -> OrderLine | None:
    """The line a partial void left in place of `voided`, or None."""
    # TODO: #1599 index a bill's leftover lines once instead of scanning the bill per void.
    if voided.void is None:
        return None
    return next(
        (
            each
            for each in lines
            if each.id != voided.id
            and each.sent_at is not None
            and each.sent_at == voided.sent_at
            and each.round_id == voided.round_id
            and each.menu_item_id == voided.menu_item_id
            and each.created_by == voided.void.by
            and each.created_at == voided.void.at
        ),
        None,
    )


def voided_qty(lines: Sequence[OrderLine], voided: OrderLine) -> Decimal:
    """The units a void took: the whole line, or what a partial void left out of it."""
    rest = remainder_of(lines, voided)
    whole = _whole(voided.qty)
    kept = None if rest is None else _whole(rest.qty)
    if whole is None or kept is None or kept > whole:
        return voided.qty
    return whole - kept


def voided_gross(lines: Sequence[OrderLine], voided: OrderLine) -> int:
    """What the units a void took are worth: the line's gross, or, for a partial void, the
    taken units at the line's price, rounded once."""
    taken = voided_qty(lines, voided)
    if taken == voided.qty:
        return voided.amounts.gross
    return line_gross(voided.model_copy(update={"qty": taken}))
