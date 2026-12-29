"""#1854 (proposed, recommended default "cerrar-en-cero", waiter loop r58): a bill its discounts
or courtesies leave at $0.00 closes with one tap, "Cerrar cuenta · $0.00", and no payment
(contract 03 section 5.1, `closed`). A staff meal ("Comida de personal", 100 % off the bill) is
the usual one.

- `closes_at_zero`: when the tablet offers it (`apps/app/src/local/closeAtZero.ts`,
  `canCloseAtZero`; shared vectors `packages/api-contracts/vectors/close_at_zero.json`): the bill
  is open, has a line that counts, its total is 0, nothing is due and no payment stands. A bill
  with no line that counts is empty: it is cancelled ("Cancelar cuenta"), never closed this way.
- The close is a `closed` event whose `data.line_ids` names the lines that counted when it was
  made (each id in its canonical form). Its person needs `pos.pay`, like a payment's
  (`zero_closers`, read by `flags`).
- `missed_by_zero_close`: a bill stored closed with no payment standing that holds a line that
  counts named by no such event: a dish another tablet added while it was closed at $0.00, or a
  close with no payment that names nothing (an older tablet), or more different named lists than
  the bill's reopenings plus one (a second close naming a dish added after the first; a
  reopening counts once per cycle, never a "Deshacer cobro"). It is stored as merged, never
  refused, and is `sync_conflict` for a person (`flags.needs_a_person`): under a whole-bill
  100 % discount the new dish is free too, so `due` alone never shows it. Pure, read from the
  merged document (events are a union by id), so any order of arrival ends the same.

The corte counts such a bill like any closed one (`shift_report`): its discount in `discounts`,
each courtesy in `courtesy_items` with its reason, nothing in sales, voids or waste.
"""

from uuid import UUID

from tamal_contracts.money import counts
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderStatus
from tamal_pos_core.cancel_cycle import event_cycle
from tamal_pos_core.undo_charge import undo_charge_of
from tamal_pos_core.walkout import standing_walkout

ZERO_CLOSE_LINES = "line_ids"
"""The key of a $0.00 close's `closed` event `data` that names the lines it saw."""


def _paid(order: Order) -> bool:
    """A payment stands (one not reversed)."""
    return any(payment.reversal is None for payment in order.payments)


def closes_at_zero(order: Order) -> bool:
    """The tablet offers "Cerrar cuenta · $0.00": open, a line that counts, total 0, nothing due
    and no payment standing (`close_at_zero.json`)."""
    return (
        order.status is OrderStatus.open
        and any(counts(line) for line in order.lines)
        and order.totals.total == 0
        and order.totals.due == 0
        and not _paid(order)
    )


def zero_close_lines(event: OrderEvent) -> frozenset[UUID] | None:
    """The lines a $0.00 close saw; None: `event` is no such close (not `closed`, or its `data`
    has no list under `line_ids`). An entry that is no id names nothing."""
    if event.kind is not OrderEventKind.closed:
        return None
    raw = event.data.get(ZERO_CLOSE_LINES)
    if not isinstance(raw, list):
        return None
    seen: set[UUID] = set()
    for entry in raw:
        if not isinstance(entry, str):
            continue
        try:
            named = UUID(entry)
        except ValueError:
            continue
        if str(named) == entry:  # the canonical form only, as `remakes` reads its ids
            seen.add(named)
    return frozenset(seen)


def zero_closers(order: Order) -> list[UUID]:
    """The people of the order's $0.00 closes: each needs `pos.pay`."""
    return [event.by for event in order.events if zero_close_lines(event) is not None]


def missed_by_zero_close(order: Order) -> bool:
    """Stored closed with no payment standing, and a line that counts is named by no $0.00
    close of the order, or its $0.00 closes name more different lists than its reopenings plus
    one: a person looks (`sync_conflict`)."""
    if order.status is not OrderStatus.closed or _paid(order):
        return False
    # #1994 (proposed): a bill closed as a walkout with nothing paid is no $0.00 close; a dish
    # added after it is caught by `walkout.walkout_differs`
    if standing_walkout(order) is not None:
        return False
    lists = {named for event in order.events if (named := zero_close_lines(event)) is not None}
    # More different lists than closings: two $0.00 closes with no reopening between them saw
    # different dishes (a second close naming a dish added after the first). Two tablets that
    # close the same bill name the same dishes; a reopening and a new close may name more.
    # Counts, never clocks, so any order of arrival reads the same. A tampered tablet can still
    # name a dish it has yet to add in its one close: its limit is the PIN the 100 % needed.
    # A reopening counts once per cycle (two tablets may send the same one), and never the
    # `reopened` half of a "Deshacer cobro" (#1287), which needs no PIN: a charge and its undo
    # would otherwise buy a second list. Not read by clocks either: a PIN-proven reopening of an
    # earlier, paid cycle still allows one more list (written down in contract 03 section 5.2).
    # A `data.cycle` that is no whole number (any JSON may come) is no cycle: the event counts
    # by its own id, and nothing unhashable reaches the set. `undo_charge_of` with no
    # `unvouched` reads a late undo as an undo too: fewer reopenings count, so only more flags.
    undo = undo_charge_of(order).events
    reopenings = len(
        {
            cycle if (cycle := event_cycle(event)) is not None else str(event.id)
            for event in order.events
            if event.kind is OrderEventKind.reopened and event.id not in undo
        }
    )
    if len(lists) > reopenings + 1:
        return True
    seen: set[UUID] = set().union(*lists)
    return any(counts(line) and line.id not in seen for line in order.lines)
