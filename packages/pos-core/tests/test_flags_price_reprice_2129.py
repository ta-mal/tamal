"""TM-2129 (waiter loop r123): the owner changes a dish's price while a waiter's line of it is
unsent, and the tablet gives the unsent line a new version at the menu's new price (contract
client rule 2, `replaces_line_id`). The server checks each line once, when it first arrives
(section 5.2 `price_changed`): the stored line at the old price is never checked again, the new
version at the menu's price raises nothing, and a version rung at the old price after the change
is stored with the price the tablet sent and held `price_changed`, never refused. A rise and a
drop alike."""

from dataclasses import replace

import pytest
from pos_documents import CTX, ITEMS, STAFF, line, order

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.context import MenuPrices, PushContext

BEER = ITEMS[0]
OLD = 4500


def _context(price: int) -> PushContext:
    prices = MenuPrices(price_on=lambda item, _day: price if item == BEER else None)
    return replace(CTX, staff=STAFF, menu_item_ids=ITEMS, menu_prices=prices)


def _version(of: p.OrderLine, n: int, price: int, qty: str) -> p.OrderLine:
    """A new version of the unsent line `of` (client rule 2), born 60 s after it."""
    return line(n, price, qty, t=60).model_copy(update={"replaces_line_id": of.id})


def _with(stored: p.Order, old: p.OrderLine, new: p.OrderLine) -> p.Order:
    """The order with the old line and its new version (`priced` marks the old superseded)."""
    return order([old, new], t=60, id=stored.id)


def _stored(rung: p.OrderLine) -> p.Order:
    """The order as the server holds it after the push from before the price change."""
    first = merge_order(None, order([rung]), _context(OLD))
    assert first.result.flags == [] and first.document is not None
    return first.document


def _merged(stored: p.Order, new_line: p.OrderLine, menu: int) -> tuple[list[SyncFlag], int]:
    merged = merge_order(stored, _with(stored, stored.lines[0], new_line), _context(menu))
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    return merged.result.flags, merged.document.totals.total


@pytest.mark.parametrize("new", [5500, 3500], ids=["rise", "drop"])
def test_the_new_version_at_the_menus_new_price_raises_nothing(new: int) -> None:
    rung = line(1, OLD)
    stored = _stored(rung)
    assert _merged(stored, _version(rung, 2, new, "2"), new) == ([], 2 * new)


@pytest.mark.parametrize("new", [5500, 3500], ids=["rise", "drop"])
def test_a_version_at_the_old_price_after_the_change_is_stored_and_held(new: int) -> None:
    rung = line(1, OLD)
    stored = _stored(rung)
    # stored with the price the tablet sent, never rewritten, and held for the manager
    assert _merged(stored, _version(rung, 2, OLD, "2"), new) == (
        [SyncFlag.price_changed],
        2 * OLD,
    )
