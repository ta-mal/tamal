"""#1994 (proposed, recommended default "fuga-gerente", waiter loop r98): "Se fue sin pagar", a
guest who left without paying the rest of the bill (contract 03 section 5.1, `walked_out`).

- **The fact**: the device closes the order (status `closed`, a `closed` event) and adds a
  `walked_out` event at the same instant, `data` `{cycle, amount}`, with a manager's PIN proof in
  `authorized_by` (`pos.void`, every time: `event_proofs.MANAGER_EVENTS`). Nothing is rewritten.
- **Which one counts** (`standing_walkout`): on a bill stored closed that still owes (`due` above
  0), the earliest (`at`, then id) `walked_out` of its current cycle (`cancel_cycle`) with an
  `authorized_by` and a `data.amount` above 0 (`walkout_data.walkout_seen`), that the server did
  not mark `unproven` or that a manager vouched for. A
  walkout of an earlier cycle (the bill was reopened since) counts for nothing.
- **The amount** (`walkout_amount`): what the closed bill still owes, its `totals.due`, up to
  the walkout's `data.amount` (what the manager's proof signed,
  `pin.walkout_authorization_message`), while such a walkout stands; else 0. A walkout with no
  such amount counts for nothing. The payments taken stay collected and stay sales; anything
  owed above the signed amount stays a sale owed (and `sync_conflict`).
- **The sale** (`sale_total`, `sale_tax`): the bill's total less the walkout amount, and its IVA
  less the share of IVA in that amount (rounded once, half up, as the sales facts' `_part`).
  The corte's `net_sales` and `tax`, the day's sales and each waiter's sales read these; the
  dishes stay cooked (no void, no waste) and nothing is charged to the waiter.
- **A person looks** (`walkout_differs`): a bill closed with a standing walkout whose `due` is
  not the walkout's `data.amount` (a dish or a payment added after it on another tablet) is
  `sync_conflict` (`flags`), still stored as merged.

Pure, read from the merged document (events are a union by id), so any order of arrival ends
the same. The tablet's twin is `apps/app/src/local/walkout.ts`.
"""

from decimal import Decimal

from tamal_contracts.money import round_half_up
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderStatus
from tamal_pos_core.cancel_cycle import current_cycle, event_cycle
from tamal_pos_core.event_proofs import counts, vouched_events
from tamal_pos_core.walkout_data import walkout_seen


def standing_walkout(order: Order) -> OrderEvent | None:
    """The walkout that counts on `order` (see the module), or None."""
    if order.status is not OrderStatus.closed or order.totals.due <= 0:
        return None
    cycle = current_cycle(order)
    vouched = vouched_events(order)
    found = [
        event
        for event in order.events
        if event.kind is OrderEventKind.walked_out
        and event.authorized_by is not None
        and walkout_seen(event) is not None
        and event_cycle(event) == cycle
        and counts(event, vouched)
    ]
    if not found:
        return None
    return min(found, key=lambda event: (instant_ms(event.at), str(event.id)))


def walkout_amount(order: Order) -> int:
    """While a walkout stands: what the closed bill still owes, up to the amount the manager's
    proof signed (`data.amount`; security review of #1994: a dish, a reversal or a payment held
    back after it never leaves the sales on its own). Else 0."""
    event = standing_walkout(order)
    if event is None:
        return 0
    return min(order.totals.due, walkout_seen(event) or 0)


def _tax_part(tax: int, amount: int, whole: int) -> int:
    """The IVA in `amount` of a `whole` that holds `tax`."""
    return round_half_up(Decimal(tax * amount) / whole) if whole else 0


def sale_total(order: Order) -> int:
    """The bill's sale: its total less the walkout amount (never below 0)."""
    return max(0, order.totals.total - walkout_amount(order))


def sale_tax(order: Order) -> int:
    """The IVA of the bill's sale: its IVA less the share of it in the walkout amount."""
    walked = min(walkout_amount(order), order.totals.total)
    if walked <= 0:
        return order.totals.tax
    return max(0, order.totals.tax - _tax_part(order.totals.tax, walked, order.totals.total))


def walkout_differs(order: Order) -> bool:
    """A standing walkout whose `data.amount` is not what the bill owes now: a person looks."""
    event = standing_walkout(order)
    return event is not None and walkout_seen(event) != order.totals.due
