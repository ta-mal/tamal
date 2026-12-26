"""#1602 (proposed, recommended default): who held an order, from the hand-overs the server can
verify, never from a field a tablet sets.

A hand-over is a `waiter_changed` event (`data.from`, `data.to`). It counts toward who held the
table, and so whose card tips are whose (`waiter_at`), only when:

- the server did not mark it `unproven` (`OrderEvent.unproven`, set once when it arrives): its
  maker had a PIN session on the tablet that pushed it (#1575), and was its giver (`from`), its
  receiver (`to`, "Cambiar mesero" on her own tablet, or a "Deshacer"), or a manager
  (`pos.reopen`, as `by` or a proven `authorized_by`): `event_proofs.unbacked_hand_overs` marks
  the rest; or
  a manager vouched for it (`event_vouched`, #1580);
- and its `from` held the table then, by the hand-overs counted before it (`counted_hand_overs`):
  the chain starts with who opened the order and takes, each time, the earliest hand-over (by
  clock, then id) from whoever holds it. A clock is its tablet's, so two quick hand-overs whose
  clocks came out reversed (#1275) still chain in their real order. A manager's vouch makes a
  hand-over count even when its `from` did not hold the table (the way to settle two tablets that
  handed the table on at once).

Each counted hand-over takes effect at its own clock, but never before the one that gave its
`from` the table, so a backdated or slow-clock hand-over never reaches into an earlier holder's
time. A hand-over that does not count is kept and flagged on the order
(`SyncFlag.hand_over_unverified`, `hand_over_unverified`), never refused, and moves no tip; so is
an `assigned_to` that names someone the counted hand-overs do not leave holding the table (a
reassign with no hand-over). All of it reads only the order's facts and the server's marks, which
are set once, so every device and the server agree in any order of arrival. The app's
`apps/app/src/local/handOvers.ts`. Pure.
"""

import datetime as dt
from bisect import bisect_right
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core.event_proofs import vouched_events


@dataclass(frozen=True)
class HandOver:
    """A counted hand-over: from when (`at`: its clock, never before the one before it in the
    chain) the table is `to`'s, and the event's id."""

    id: UUID
    at: dt.datetime
    to: str


def _ms(at: dt.datetime) -> dt.datetime:
    """To the millisecond, as the app's `Date.parse` reads an instant."""
    return at.replace(microsecond=at.microsecond // 1000 * 1000)


def canonical_staff(value: object) -> UUID | None:
    """An id as the app compares it: the canonical lowercase spelling only (the app compares the
    text), so any other is nobody on both sides."""
    if not isinstance(value, str):
        return None
    try:
        staff = UUID(value)
    except ValueError:
        return None
    return staff if str(staff) == value else None


@dataclass(frozen=True)
class _Move:
    at: dt.datetime
    key: str
    id: UUID
    frm: str
    to: str
    vouched: bool
    by_receiver: bool
    """Made by its `to` (not its `from`): "Cambiar mesero" on the receiver's tablet, a
    "Deshacer". Not a manager's: one made by neither end is marked unless a manager's."""


def _moves(order: Order) -> list[_Move]:
    """The hand-overs that may count (not marked, or vouched for), by (clock, id)."""
    vouched = vouched_events(order)
    return sorted(
        (
            _Move(_ms(e.at), str(e.id), e.id, frm, to, e.id in vouched, str(e.by) == to != frm)
            for e in order.events
            if e.kind is OrderEventKind.waiter_changed
            and isinstance(frm := e.data.get("from"), str)
            and isinstance(to := e.data.get("to"), str)
            and (not e.unproven or e.id in vouched)
        ),
        key=lambda m: (m.at, m.key),
    )


def counted_hand_overs(order: Order) -> list[HandOver]:
    """The hand-overs that count, in the order they handed the table on (see the module).

    Skeptic review: of two hand-overs from the same holder with no hand-over back to her between
    their clocks (one time with the table), one made by its receiver never beats a later one made
    by the giver or a manager: a receiver who backdates her hand-over cannot push out the waiter
    the giver really handed the table to. The receiver's is left out for good."""
    moves = _moves(order)
    # by giver, in clock order; a vouched one may be taken whoever holds the table
    by_from: dict[str, list[int]] = {}
    forced: list[int] = []
    to_times: dict[str, list[dt.datetime]] = {}
    for i, m in enumerate(moves):
        (forced if m.vouched else by_from.setdefault(m.frm, [])).append(i)
        to_times.setdefault(m.to, []).append(m.at)
    # for each queue position, the next position whose hand-over is not by its receiver
    strong_after: dict[str, list[int | None]] = {}
    for frm, queue in by_from.items():
        after: list[int | None] = [None] * (len(queue) + 1)
        for pos in range(len(queue) - 1, -1, -1):
            after[pos] = after[pos + 1] if moves[queue[pos]].by_receiver else pos
        strong_after[frm] = after
    heads = dict.fromkeys(by_from, 0)
    next_forced = 0
    holder = str(order.opened_by)
    since: dt.datetime | None = None
    chain: list[HandOver] = []
    while True:
        queue = by_from.get(holder, [])
        head = heads.get(holder, 0)
        own: int | None = None
        if head < len(queue):
            own = queue[head]
            later = strong_after[holder][head + 1]
            if moves[own].by_receiver and later is not None:
                back = to_times.get(holder, [])
                start, end = moves[own].at, moves[queue[later]].at
                cut = bisect_right(back, start)
                if not (cut < len(back) and back[cut] < end):
                    heads[holder] = head = later
                    own = queue[head]
        vouch = forced[next_forced] if next_forced < len(forced) else None
        if own is None and vouch is None:
            return chain
        i = min(x for x in (own, vouch) if x is not None)
        if i == vouch:
            next_forced += 1
        else:
            heads[holder] = head + 1
        move = moves[i]
        since = move.at if since is None else max(since, move.at)
        chain.append(HandOver(id=move.id, at=since, to=move.to))
        holder = move.to


def _marked_from(order: Order) -> list[tuple[dt.datetime, str]]:
    """The clock and `from` of each hand-over the server marked that nobody vouched for."""
    vouched = vouched_events(order)
    return [
        (_ms(e.at), frm)
        for e in order.events
        if e.kind is OrderEventKind.waiter_changed
        and e.unproven
        and e.id not in vouched
        and isinstance(frm := e.data.get("from"), str)
    ]


def waiter_at(order: Order, at: dt.datetime) -> UUID | None:
    """Who held the order at `at`: who opened it, then each counted hand-over's `to` from when it
    took effect (`counted_hand_overs`). Never `assigned_to`. A `to` that is no id is nobody
    (None). The app's `waiterAt`.

    Security review: nobody (None) from a hand-over the server marked whose `from` held the
    table then, until the next counted one: a giver who makes his own hand-over fail the check (no
    PIN session) does not keep the tips of the waiter who serves after it. A manager's vouch
    gives them to her."""
    when = _ms(at)
    who = str(order.opened_by)
    since: dt.datetime | None = None
    for move in counted_hand_overs(order):
        if move.at > when:
            break
        who, since = move.to, move.at
    if any(
        frm == who and t <= when and (since is None or t >= since) for t, frm in _marked_from(order)
    ):
        return None
    return canonical_staff(who)


# TODO: #1620 a manager's screen to vouch for a flagged hand-over (no screen offers one yet).
def gave_away_unverified(order: Order, staff_id: UUID | None) -> bool:
    """Security review: the server marked a hand-over of the order from `staff_id` (one nobody
    vouched for). A payout to him of a tip of this order is flagged `tip_not_theirs`: his
    hand-over's clock cannot be trusted (one dated ahead is marked when it arrives), so its tips
    may be the receiver's."""
    return staff_id is not None and any(frm == str(staff_id) for _, frm in _marked_from(order))


def hand_over_unverified(order: Order) -> bool:
    """#1602 (proposed): the order has a hand-over that does not count, or its `assigned_to` is
    not who the counted ones leave holding it. Worked out from the document alone, so it goes
    away when a manager's vouch makes the history whole (a state flag, never sticky)."""
    chain = counted_hand_overs(order)
    counted = {move.id for move in chain}
    holder = chain[-1].to if chain else str(order.opened_by)
    return str(order.assigned_to) != holder or any(
        e.kind is OrderEventKind.waiter_changed and e.id not in counted for e in order.events
    )
