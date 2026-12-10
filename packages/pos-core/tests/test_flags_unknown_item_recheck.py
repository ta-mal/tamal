"""#517 item 1 (proposed, the recommended default): a line that reached the server while its
menu item was unknown (inactive, or not in the catalog) was never price-checked, because
`unknown_menu_item` is worked out again on every push and is not kept. On the push that finds
every item of the order known again, the server checks the lines it already held, on the same
days as a new line, so a taco rung at an old price while the item was off is held then.

Tacos cost 120.00 today and 110.00 yesterday (`test_flags_price.MENU`).
"""

import datetime as dt
from dataclasses import replace
from functools import partial
from uuid import UUID

from pos_documents import ITEMS, T0, line, order
from test_flags_price import KNOWS, TACOS

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.context import PushContext, business_date

OFF = UUID(int=999)  # an item the catalog does not know
UNKNOWN = replace(KNOWS, menu_item_ids=frozenset(ITEMS) - {TACOS})
DAY_OF = partial(business_date, timezone="America/Mexico_City", cutoff=dt.time(5))
AT_T0 = replace(KNOWS, received_at=T0, business_date_of=DAY_OF)


def _stored(*lines: p.OrderLine, opened: dt.datetime = T0) -> p.Order:
    document = order(list(lines), t=10, opened_at=opened, business_date=DAY_OF(opened))
    return document.model_copy(update={"flags": [SyncFlag.unknown_menu_item]})


def _again(stored: p.Order, *more: p.OrderLine) -> p.Order:
    """The same order pushed again a minute later, with `more` lines."""
    lines = [*stored.lines, *more]
    return order(lines, t=70, opened_at=stored.opened_at, business_date=stored.business_date)


def _off(n: int, price: int) -> p.OrderLine:
    return line(n, price).model_copy(update={"menu_item_id": OFF})


def _flags(stored: p.Order, pushed: p.Order, ctx: PushContext = KNOWS) -> list[SyncFlag]:
    return merge_order(stored, pushed, ctx).result.flags


def test_a_line_stored_while_its_item_was_unknown_is_checked_once_the_item_is_known() -> None:
    stored = _stored(line(1, 11000))
    flags = _flags(stored, _again(stored))
    assert SyncFlag.price_changed in flags
    assert SyncFlag.unknown_menu_item not in flags
    # at the menu's price of its day, nothing is held
    honest = _stored(line(1, 12000))
    assert SyncFlag.price_changed not in _flags(honest, _again(honest))
    # while the item is still unknown nothing is checked yet, and the flag stays
    assert _flags(stored, _again(stored), UNKNOWN) == [SyncFlag.unknown_menu_item]
    # nor while another item of the order is still unknown: only the push that clears the flag
    # checks, so a line checked on arrival is not checked again on every push
    two = _stored(line(1, 11000), _off(2, 5000))
    assert _flags(two, _again(two)) == [SyncFlag.unknown_menu_item]


def test_a_backdated_order_is_checked_on_the_day_received_too() -> None:
    # a tablet that opened the order yesterday, when tacos cost 110.00, is held at 110.00 when
    # the server receives it today, as a new line would be (#463)
    yesterday = T0 - dt.timedelta(days=1)
    stored = _stored(line(1, 11000), opened=yesterday)
    assert SyncFlag.price_changed in _flags(stored, _again(stored), AT_T0)
