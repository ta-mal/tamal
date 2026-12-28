"""#1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): a change that does
not touch the price keeps a line's discount.

A line nobody sent is changed by a new line that names it (`replaces_line_id`). A manager's proof
of a discount signs the line's id, so a new version that carried the discount would carry one no
proof stands behind. Since #1838 a tablet lets a waiter change the kitchen's words and the line's
place on a line with a discount or courtesy (its note, allergy marks, seat, an option that costs
nothing) with no PIN, and the new version carries the discount as it was. The server takes that
carried discount as the one the replaced line holds, already proven (or already flagged) when it
arrived, so it asks no new proof. A new version that charges something else (another count,
dish, price or priced option) is no such change: its discount still needs a proof of its own, so
an older or modified tablet's push is stored as sent and flagged `identity_unverified`, never
refused and never repriced. The tablet reads the same rule (`apps/app/src/local/discountCarry.ts`);
shared vectors in `packages/api-contracts/vectors/discount_carry.json`.
"""

from collections.abc import Mapping
from uuid import UUID

from tamal_contracts.pos import OrderLine


def _priced_options(line: OrderLine) -> list[tuple[str, int, int]]:
    """The options that cost something, in one order: option, amount and how many times."""
    return sorted(
        (str(m.option_id), m.price_delta, m.qty) for m in line.modifiers if m.price_delta != 0
    )


def keeps_price(before: OrderLine, after: OrderLine) -> bool:
    """Whether `after` charges what `before` charged: the same dish, count or kilos, price, IVA
    and options that cost something, and no manager's price approval on either (that proof is for
    a line's own id). The note, the allergy marks, the seat (and so its check) and the options
    that cost nothing may differ."""
    return (
        before.menu_item_id == after.menu_item_id
        and bool(before.sold_by_weight) == bool(after.sold_by_weight)
        and before.qty == after.qty
        and before.price == after.price
        and before.tax_rate == after.tax_rate
        and before.price_approval is None
        and after.price_approval is None
        and _priced_options(before) == _priced_options(after)
    )


def carried_discount(line: OrderLine, held: Mapping[UUID, OrderLine]) -> bool:
    """Whether `line`'s discount is the one of the line it replaces, carried by a change that
    keeps the price. `held`: the lines that line may be, by id (the stored order's and the
    pushed one's, each already checked for its own discount)."""
    if line.discount is None or line.replaces_line_id is None:
        return False
    before = held.get(line.replaces_line_id)
    return (
        before is not None
        and before.id != line.id
        and before.discount == line.discount
        and keeps_price(before, line)
    )
