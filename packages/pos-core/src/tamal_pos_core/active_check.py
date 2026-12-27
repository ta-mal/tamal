"""#1737 (proposed, recommended default, waiter loop r34, design addition): "cuenta-activa". After
a table is split by dish, the waiter taps a check on the Cuentas strip and every dish he adds goes
there until he taps another; a seat chip picks the check its seat's dishes are on; "Pasar a
Cuenta 2" on a line moves a dish already added.

Nothing new is stored. The current check is the tablet's own choice for the next dish (the server
never places a dish: the device that adds it writes its `check_id`). A move is the line's `check`
fact (`check_id`, `share_check_ids` emptied, the clock `changed_at.check`, #172 and #1618), so the
server merges it like any other change of that fact: fact by fact, the later clock winning, any
number of devices in any order of arrival ending the same; it stores what arrives, never refusing,
and flags (`sync_conflict`) a check paid more than it now owes and a dish moved onto a check after
that check was charged (`moved_onto_paid`). The server refuses nothing by the rules below: they are
what a tablet does, kept here with the tablet's twin so both read the same vectors.

What stays as it is (a payment is never rewritten, #1695's rule):
- a dish on a check with a payment that stands, or shared with one, never moves;
- no dish moves onto a check with a payment that stands, and such a check is never the current
  one (a new dish then goes where it always went: the first check not paid);
- only a split by dish has a current check: a split by seat places a dish by its seat (#1289) and
  an equal split divides everything.

The tablet's twin is `apps/app/src/local/activeCheck.ts`; both read the cases in
`packages/pos-core/tests/vectors/active_check.json`. Ids compare in their canonical form."""

import datetime as dt
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from tamal_contracts.money import counts
from tamal_contracts.pos import Check, CheckStatus, Order, OrderStatus, SplitMode

Refusal = Literal[
    "closed", "not_split", "line_gone", "not_in_split", "same_check", "line_paid", "check_paid"
]


@dataclass(frozen=True, slots=True)
class Move:
    refused: Refusal | None = None
    paid_check: UUID | None = None
    """With `line_paid` or `check_paid`: the check (first by `seq`) whose payment stands."""


def _in_split(order: Order) -> list[Check]:
    return sorted((c for c in order.checks if c.in_split), key=lambda c: (c.seq, str(c.id)))


def _paid(order: Order) -> set[UUID]:
    """The checks a payment that stands (not reversed) points at."""
    return {x.check_id for x in order.payments if x.reversal is None}


def pickable(order: Order) -> bool:
    """True when the Cuentas strip picks the current check: an open order split by dish into two
    or more checks."""
    return (
        order.status is OrderStatus.open
        and order.split_mode is SplitMode.by_item
        and len(_in_split(order)) >= 2
    )


def first_check(order: Order) -> UUID:
    """Where a new dish goes when nothing else decides: the first check of the split that is not
    paid (the first, if all are)."""
    checks = _in_split(order)
    first = next((c for c in checks if c.status is not CheckStatus.paid), None)
    chosen = first or (checks[0] if checks else None)
    if chosen is None:
        raise ValueError("the order has no check")
    return chosen.id


def can_pick(order: Order, check_id: UUID | None) -> bool:
    """True when `check_id` may be the current check: a check of the split by dish with no
    payment standing."""
    if check_id is None or not pickable(order):
        return False
    ids = {c.id for c in _in_split(order)}
    return check_id in ids and check_id not in _paid(order)


def new_dish_check(order: Order, picked: UUID | None) -> UUID:
    """The check a new dish goes on: the current one when it may be picked; else, in a split by
    dish, the first check that may be (the one the strip lights); else `first_check`."""
    if picked is not None and can_pick(order, picked):
        return picked
    if pickable(order):
        first = next((c.id for c in _in_split(order) if can_pick(order, c.id)), None)
        if first is not None:
            return first
    return first_check(order)


def seat_home(order: Order, seat: int | None) -> UUID | None:
    """The check a seat belongs to in a split by dish: the one that holds every dish of that seat
    no other check shares. None when the order has no current check, the seat has no such dish,
    its dishes sit on two or more checks, or that check may not be picked (a payment stands)."""
    if seat is None or not pickable(order):
        return None
    homes = {
        line.check_id
        for line in order.lines
        if counts(line) and line.seat == seat and not line.share_check_ids
    }
    if len(homes) != 1:
        return None
    (home,) = homes
    return home if can_pick(order, home) else None


def move_line(order: Order, line_id: UUID, to: UUID) -> Move:
    """Whether "Pasar a" may put the dish `line_id` whole on the check `to`, or why not. A dish
    some checks share goes whole onto `to` (its share ends), also when `to` is one of them."""
    if order.status is not OrderStatus.open:
        return Move(refused="closed")
    if order.split_mode is not SplitMode.by_item:
        return Move(refused="not_split")
    line = next((x for x in order.lines if x.id == line_id), None)
    if line is None or not counts(line):
        return Move(refused="line_gone")
    checks = _in_split(order)
    if to not in {c.id for c in checks}:
        return Move(refused="not_in_split")
    if line.check_id == to and not line.share_check_ids:
        return Move(refused="same_check")
    paid = _paid(order)
    seq = {c.id: (c.seq, str(c.id)) for c in order.checks}
    held = sorted(
        ({line.check_id, *line.share_check_ids} & paid), key=lambda c: seq.get(c, (0, ""))
    )
    if held:
        return Move(refused="line_paid", paid_check=held[0])
    if to in paid:
        return Move(refused="check_paid", paid_check=to)
    return Move()


def moved_onto_paid(order: Order) -> bool:
    """True when, in a split by dish, a dish's check fact (`changed_at.check`) is later than a
    payment that stands on a check the dish now sits on or shares: it was moved there after that
    check was charged, which a tablet never does (`check_paid`), so two tablets crossed (one took
    the check while the other, offline, moved a dish onto it) and the check now owes a dish its
    guests may never pay. The server stores it as sent and a person looks (`sync_conflict`,
    `flags.needs_a_person`). Read from the merged document, so any order of arrival ends the
    same. A move off a charged check shows already as a check paid more than it owes."""
    if order.split_mode is not SplitMode.by_item:
        return False
    charged: dict[UUID, list[dt.datetime]] = {}
    for x in order.payments:
        if x.reversal is None:
            charged.setdefault(x.check_id, []).append(x.created_at)
    for line in order.lines:
        moved = line.changed_at.check
        if moved is None or not counts(line):
            continue
        for check_id in {line.check_id, *line.share_check_ids}:
            if any(at < moved for at in charged.get(check_id, [])):
                return True
    return False
