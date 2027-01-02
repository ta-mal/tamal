"""The sales that changed shift after a shift's count (contract 03 section 5.5 rule 8, since
v0.17, #383 cases 2 and 3; ERMO's decision of 2026-12-10, "Show a moved line").

A sale is decided by the documents (`tamal_pos_core.sale_shift`), and documents reach the server
in any order. Three kinds of fact can move a sale after the shift it counted in was counted:

- a payment from a tablet that was offline: the order had none, so it went to the shift open
  where it ended (rule 2), and the payment now decides (rule 1);
- a shift the server did not have: a payment into it read as a stray (rule 5), and decides once
  the shift arrives;
- an end event from a tablet whose clock is behind: it becomes the order's first end (rule 0),
  so another shift may be open then, or another payment the closing one.

The sale moves to the shift the rules give, and the counted shift's report lists it: what the
server had when it stored the shift's close, against what it has now. `Receipts` says when the
server first stored each fact, by its own clock; only the server and the mock have it, so a
tablet's own sum lists no move (nothing reached it after the count).
"""

import datetime as dt
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from itertools import takewhile
from uuid import UUID

from tamal_contracts.pos import MovedSale, Order, OrderStatus, Shift
from tamal_pos_core.sale_shift import ENDS, first_end, sale_shift_id
from tamal_pos_core.walkout import sale_total


@dataclass(frozen=True, slots=True)
class StoredEnd:
    """An order's end columns as a write stored them, and when (#476, `pos_order.end_history`)."""

    received: dt.datetime
    status: OrderStatus
    closed_at: dt.datetime | None
    cancelled_at: dt.datetime | None


@dataclass(frozen=True, slots=True)
class Receipts:
    """When the server first stored each fact, by its own clock (one clock for all of them:
    the database's for the server, the mock's own). One map per kind, by id: a device picks
    the ids, so a payment may carry a shift's id. A fact not in its map is taken as stored from
    the start, before any count."""

    payments: Mapping[UUID, dt.datetime]
    events: Mapping[UUID, dt.datetime]
    """Order events."""
    shifts: Mapping[UUID, dt.datetime]
    """Shifts: when their row was first stored (their opening, or a shift stored closed)."""
    closes: Mapping[UUID, dt.datetime]
    """When the server first stored each shift's close, by shift id. A closed shift not in it
    lists no move: when it was counted is not known."""
    ends: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """When the server first stored each order's `closed_at` or `cancelled_at`, by order id
    (#466): an end the order may have with no `closed` or `cancelled` event. Unlike the maps
    above, an order not in it has no such end on record: its `closed_at` and `cancelled_at`
    are not read as known at the count, and an order ended only by them is not listed."""
    end_columns: Mapping[UUID, Sequence[StoredEnd]] = field(default_factory=dict)
    """Each order's status, `closed_at` and `cancelled_at` every time the server stored a change
    of them once it had an end (#476), in the order stored, the first one at its `ends` time.
    The order at a count takes the last one received by then; none by then: no end in those
    columns then. An order with none here (the mock; one ended before #466 with no end event;
    one whose end changed more than 32 times; the mock keeps it the same way, #502) is read with
    its columns as they are now."""
    reversals: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1560 (proposed): when the server stored the reversal each payment holds, by payment id
    (`pos_payment.reversal_received_at`: a reversal that replaces it, an earlier one, is a new
    receipt). Since #1824 (review round 2) a reversal stored after a closed shift's close never
    makes that drawer give back another shift's waiter's cash its receipts received
    (`shifts.late_reversals`). A payment not in it is taken as stored from the start."""


def _known(stored: Mapping[UUID, dt.datetime], fact: UUID, count: dt.datetime) -> bool:
    when = stored.get(fact)
    return when is None or when <= count


def _ended_by_fields(order: Order) -> bool:
    """Whether the order has an end in its own fields (`first_end_of`'s fallback)."""
    if order.status is OrderStatus.closed:
        return order.closed_at is not None
    return order.status is OrderStatus.cancelled and order.cancelled_at is not None


def _columns_at(order: Order, history: Sequence[StoredEnd], count: dt.datetime) -> Order:
    """`order` with its status, `closed_at` and `cancelled_at` as the last entry of `history`
    received by `count` has them (#476); with none by then, it had no end in those columns.
    Last in the array, not the latest `received`: `received` is when the writing transaction
    began, and of two pushes that overlap the one that began first may write last, so its entry
    is what the row held. Entries stop at the first one received after `count`: whatever was
    written after it was stored after the count too."""
    then = list(takewhile(lambda entry: entry.received <= count, history))
    if not then:
        return order.model_copy(
            update={"status": OrderStatus.open, "closed_at": None, "cancelled_at": None}
        )
    last = then[-1]
    return order.model_copy(
        update={
            "status": last.status,
            "closed_at": last.closed_at,
            "cancelled_at": last.cancelled_at,
        }
    )


def _as_counted(order: Order, receipts: Receipts, count: dt.datetime) -> Order | None:
    """The order as the server had it at `count`: its events and payments stored by then, and
    its status, `closed_at` and `cancelled_at` as stored by then (#476, `Receipts.end_columns`;
    with no history, as they are now when the server had stored an end of them by then, #466).
    None: no end of it was stored by then, so it was in no shift's sale."""
    events = [e for e in order.events if _known(receipts.events, e.id, count)]
    history = receipts.end_columns.get(order.id)
    if history:
        order = _columns_at(order, history, count)
        by_fields = _ended_by_fields(order)
    else:
        stored = receipts.ends.get(order.id)
        by_fields = _ended_by_fields(order) and stored is not None and stored <= count
    if not by_fields and not any(e.kind in ENDS for e in events):
        return None
    payments = [pay for pay in order.payments if _known(receipts.payments, pay.id, count)]
    return order.model_copy(update={"events": events, "payments": payments})


def moved_sales(
    shift: Shift, orders: Iterable[Order], shifts: Mapping[UUID, Shift], receipts: Receipts
) -> list[MovedSale]:
    """The sales of `orders` that left `shift` or came into it after the server stored its
    close: the sale at the count (the order and the shifts as the server had them then,
    `_as_counted`; in no shift when the server had no end of it then, or it ended where no
    shift was open) is not the sale now, and one of the two is `shift`. An order that ended
    after the close and arrived after the count is left to `after_close`. By when the order first
    ended, then its id. `shifts` are the location's shifts the caller holds, `shift` among
    them. Empty for an open shift, or one whose close has no receipt.

    A shift's close is taken as it is now (when another shift closed decides rule 2 too): a
    close stored after the count that changes which shift was open where an order ended is not
    listed (contract section 8)."""
    count = receipts.closes.get(shift.id)
    if shift.close is None or count is None:
        return []
    closed = shift.close.at
    then = [s for s in shifts.values() if s.id == shift.id or _known(receipts.shifts, s.id, count)]
    found: list[tuple[dt.datetime, UUID, MovedSale]] = []
    for order in orders:
        ended = first_end(order)
        if ended is None:
            continue  # it never ended: in no shift's sale, then or now
        if order.id not in receipts.ends and not any(e.kind in ENDS for e in order.events):
            continue  # its end is only `closed_at` or `cancelled_at`, with no receipt time
        counted = _as_counted(order, receipts, count)
        if counted is not None:
            before = sale_shift_id(counted, then)
        elif ended[0] > closed:
            continue  # stored after the count and ended after the close: `after_close` has it
        else:
            before = None  # ended by the close but stored after the count: in no report then
        now = sale_shift_id(order, shifts.values())
        if before == now or shift.id not in (before, now):
            continue
        other = now if before == shift.id else before
        cashier = shifts[other].opened_by if other is not None and other in shifts else None
        row = MovedSale(
            order_id=order.id, folio=order.folio,
            # #1994 (proposed): a walkout's unpaid rest is no sale
            amount=sale_total(order) if order.status is OrderStatus.closed else 0,
            from_shift_id=before, to_shift_id=now, other_cashier_id=cashier,
        )  # fmt: skip
        found.append((ended[0], order.id, row))
    return [row for _, _, row in sorted(found, key=lambda f: (f[0], f[1]))]
