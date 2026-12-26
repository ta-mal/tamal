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


def counted_hand_overs(order: Order) -> list[HandOver]:
    """The hand-overs that count, in the order they handed the table on (see the module)."""
    vouched = vouched_events(order)
    moves = sorted(
        (
            (_ms(e.at), str(e.id), e.id, frm, to, e.id in vouched)
            for e in order.events
            if e.kind is OrderEventKind.waiter_changed
            and isinstance(frm := e.data.get("from"), str)
            and isinstance(to := e.data.get("to"), str)
            and (not e.unproven or e.id in vouched)
        ),
        key=lambda m: (m[0], m[1]),
    )
    # by giver, in clock order; a vouched one may be taken whoever holds the table
    by_from: dict[str, list[int]] = {}
    forced: list[int] = []
    for i, (_, _, _, frm, _, vouch) in enumerate(moves):
        (forced if vouch else by_from.setdefault(frm, [])).append(i)
    heads = {frm: 0 for frm in by_from}
    next_forced = 0
    holder = str(order.opened_by)
    since: dt.datetime | None = None
    chain: list[HandOver] = []
    while True:
        mine = by_from.get(holder, [])
        candidates = [
            *([mine[heads[holder]]] if heads.get(holder, 0) < len(mine) else []),
            *([forced[next_forced]] if next_forced < len(forced) else []),
        ]
        if not candidates:
            return chain
        i = min(candidates)
        if next_forced < len(forced) and i == forced[next_forced]:
            next_forced += 1
        else:
            heads[holder] += 1
        moved_at, _, event_id, _, to, _ = moves[i]
        since = moved_at if since is None else max(since, moved_at)
        chain.append(HandOver(id=event_id, at=since, to=to))
        holder = to


def waiter_at(order: Order, at: dt.datetime) -> UUID | None:
    """Who held the order at `at`: who opened it, then each counted hand-over's `to` from when it
    took effect (`counted_hand_overs`). Never `assigned_to`. A `to` that is no id is nobody
    (None). The app's `waiterAt`."""
    when = _ms(at)
    who: UUID | None = order.opened_by
    for move in counted_hand_overs(order):
        if move.at > when:
            return who
        who = canonical_staff(move.to)
    return who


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
