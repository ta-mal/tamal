"""#517 item 1 (proposed, the recommended default): a line that reached the server while its
menu item was unknown (inactive, or not in the catalog) was never price-checked, because
`unknown_menu_item` is worked out again on every push and is not kept. When a later push finds
the item known again, the server checks the lines it already held, on their order's business
date, so a taco rung at an old price while the item was off is held `price_changed` then.

Tacos cost 120.00 today (`test_flags_price.MENU`); the stored order has one at 110.00.
"""

from dataclasses import replace

from pos_documents import ITEMS, line, order
from test_flags_price import KNOWS, TACOS

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order

UNKNOWN = replace(KNOWS, menu_item_ids=frozenset(ITEMS) - {TACOS})


def _stored(price: int, *flags: SyncFlag) -> p.Order:
    return order([line(1, price)], t=10).model_copy(update={"flags": list(flags)})


def _again(stored: p.Order, *more: p.OrderLine) -> p.Order:
    """The same order pushed again a minute later, with `more` lines."""
    return order([*stored.lines, *more], t=70)


def test_a_line_stored_while_its_item_was_unknown_is_checked_once_the_item_is_known() -> None:
    stored = _stored(11000, SyncFlag.unknown_menu_item)
    flags = merge_order(stored, _again(stored), KNOWS).result.flags
    assert SyncFlag.price_changed in flags
    assert SyncFlag.unknown_menu_item not in flags
    # at the menu's price of its day, nothing is held
    honest = _stored(12000, SyncFlag.unknown_menu_item)
    assert SyncFlag.price_changed not in merge_order(honest, _again(honest), KNOWS).result.flags
    # while the item is still unknown nothing is checked yet, and the flag stays
    assert merge_order(stored, _again(stored), UNKNOWN).result.flags == [SyncFlag.unknown_menu_item]
    # lines of an order that never had an unknown item were checked when they arrived; a later
    # menu change never holds them (#310)
    checked = _stored(11000)
    pushed = _again(checked, line(2, 12000, t=60))
    assert merge_order(checked, pushed, KNOWS).result.flags == []
