"""#1539 items 4 and 7 (proposed, recommended default): the server's own receive times order a
take-off against the fold and the carry, where the tablets' stamps cannot.

The carry rules (#1444, #1447) ask that the take-off came before the fold that made the copy and
before the carry, by the tablets' stamps (up to the clock tolerance). Two tablets' clocks can be
minutes apart, so an honest take-off a fast clock stamps after the fold, or a carry a slow clock
stamps before the take-off, was held for a manager. The server's receipts say more:

- a take-off the server held before this push came before the carry in this push, whatever its
  stamp (`held_before`): a tablet carries only a take-off it has seen;
- a take-off the server stored before it stored the fold (`pos_order_line.void_received_at`
  against the fold event's `created_at`, both the database's clock) came before that fold
  (`received_first`). It then stands on the folded bill even when stamped after the fold: the
  fold's own `merged` move is put back (#620; since #1539 with no `identity_unverified` of its
  own, `held_voids`).

Either one only widens the stamps; neither proves anything a modified tablet could not already
write with stamps of its choice (it picks every stamp), so the residuals of #1444 and #1447 are
unchanged. A take-off that reaches the server after the fold and is stamped after it is still
lost (the fold's move is the earlier void and stands, rule 2b): a manager takes the dish off the
bill that stays, as before. Receipts are kept from this change on: a void stored before it has
none until its line is next written (a late bound), and is judged by its stamps alone until
then."""

import datetime as dt
from collections.abc import Iterable, Mapping
from types import MappingProxyType
from typing import NamedTuple
from uuid import UUID

from tamal_contracts.pos import LineVoid, Order, OrderEventKind, OrderLine
from tamal_pos_core.copy_of import MERGED, before_join


class FoldReceipts(NamedTuple):
    """The server's receipts a push reads (`PushContext.voids_received`, `.events_received`)."""

    voids: Mapping[UUID, dt.datetime] = MappingProxyType({})
    events: Mapping[UUID, dt.datetime] = MappingProxyType({})


NO_RECEIPTS = FoldReceipts()


def held_before(void: LineVoid, held_line: OrderLine | None) -> bool:
    """A person's take-off (not a fold's move) the server held, unchanged, before this push."""
    return held_line is not None and held_line.void == void and void.reason_code != MERGED


def before_carry(
    void: LineVoid, carry_at: dt.datetime, tolerance: dt.timedelta, held_line: OrderLine | None
) -> bool:
    """The take-off came before the carry at `carry_at`: by the stamps (`before_join`), or the
    server held it before this push."""
    return before_join(void, carry_at, tolerance) or held_before(void, held_line)


def received_first(
    void: LineVoid, held_line: OrderLine | None, fold_event: UUID, receipts: FoldReceipts
) -> bool:
    """The server stored this take-off (held unchanged) strictly before it stored the fold's
    `merged_in` event `fold_event`, by its own clock. False when either has no receipt."""
    if held_line is None or not held_before(void, held_line):
        return False
    void_at, fold_at = receipts.voids.get(held_line.id), receipts.events.get(fold_event)
    return void_at is not None and fold_at is not None and void_at < fold_at


def receipts_needed(orders: Iterable[Order], held: Iterable[Order]) -> list[UUID]:
    """The orders whose receipts the server reads for a push (`orders`: what it brings; `held`:
    what the server holds of them and of the bills behind their folds): all of them, when any
    holds a `merged_in` event (no fold, no carry to order: none). Sorted, each once."""
    # TODO: #1617 read only the orders that hold or face a fold, not every order of the push.
    every = [*orders, *held]
    if not any(e.kind is OrderEventKind.merged_in for order in every for e in order.events):
        return []
    return sorted({order.id for order in every})
