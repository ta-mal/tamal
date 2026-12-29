"""TM-2102 (proposed, recommended default, waiter loop r115): a weight typed with a slip.

Weight is the one number a waiter types freehand, and a missed decimal point (35 for 0.35 kg)
charges 100 times the money and sends 35 kg to the kitchen. The tablet asks first; the server, as
a second net, flags a line of a dish sold by weight past `money.WEIGHT_CHECK_KG` or
`money.WEIGHT_CHECK_CENTAVOS` `weight_check` for the manager. The sale already happened: it is
stored as it came, never refused (docs/tamal/03-api-contract.md section 5.2).

The flag records something that happened (`flags.STICKY`): only lines new to the server are
judged, when it first learns of them, so a line it already held is never looked at again.
"""

from collections.abc import Collection
from uuid import UUID

from tamal_contracts.money import is_weight_slip, line_gross
from tamal_contracts.pos import Order, OrderLine


def is_weight_line(line: OrderLine, by_weight: Collection[UUID] | None) -> bool:
    """Whether `line` is of a dish sold by weight: its own mark (`OrderLine.sold_by_weight`) when
    set, else (a line from before the mark) the menu's, when the server has it (`by_weight`)."""
    if line.sold_by_weight is not None:
        return line.sold_by_weight
    return by_weight is not None and line.menu_item_id in by_weight


def weight_check(stored: Order | None, merged: Order, by_weight: Collection[UUID] | None) -> bool:
    """A line of `merged` the server did not hold (a new line id) is of a dish sold by weight
    and weighs or charges past the thresholds (`money.is_weight_slip`)."""
    held = set() if stored is None else {x.id for x in stored.lines}
    for line in merged.lines:
        if line.id in held or not is_weight_line(line, by_weight):
            continue
        try:
            gross = line_gross(line)
        except ValueError:  # a unit price past what the contract carries: far past the line
            return True
        if is_weight_slip(line.qty, gross):
            return True
    return False
