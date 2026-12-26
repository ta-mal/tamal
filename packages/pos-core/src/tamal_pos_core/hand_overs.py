"""#1602 (proposed, recommended default): who held an order, from the hand-overs the server can
verify, never from a field a tablet sets.

A hand-over is a `waiter_changed` event (`data.from`, `data.to`). It counts toward who held the
table, and so whose card tips are whose (`waiter_at`), only when:

- the server did not mark it `unproven` (`OrderEvent.unproven`, set once when it arrives): its
  maker had a PIN session on the tablet that pushed it (#1575), and was its giver (`from`), its
  receiver (`to`, "Cambiar mesero" on her own tablet, or a "Deshacer"), or a manager
  (`pos.reopen`, as `by` or a proven `authorized_by`), and it is not dated ahead of the server's
  clock: `event_proofs.unbacked_hand_overs` and `ahead_hand_overs` mark the rest; or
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
reassign with no hand-over).

Review round 2: what the hand-overs leave in doubt never moves a tip to nobody or to someone
else (any paired tablet could cause that); it flags a payout of it (`tip_in_doubt`), for a
manager. All of it reads only the order's facts and the server's marks, which are set once, so
every device and the server agree in any order of arrival. The app's
`apps/app/src/local/handOvers.ts`. Pure.
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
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


def _end(e: OrderEvent, name: str) -> str | None:
    value = e.data.get(name)
    return value if isinstance(value, str) else None


def _moves(order: Order) -> list[_Move]:
    """The hand-overs that may count (not marked, or vouched for), by (clock, id)."""
    vouched = vouched_events(order)
    return sorted(
        (
            _Move(_ms(e.at), str(e.id), e.id, frm, to, e.id in vouched)
            for e in order.events
            if e.kind is OrderEventKind.waiter_changed
            and (frm := _end(e, "from")) is not None
            and (to := _end(e, "to")) is not None
            and (not e.unproven or e.id in vouched)
        ),
        key=lambda m: (m.at, m.key),
    )


def _chain(moves: list[_Move], opened_by: str) -> list[int]:
    """The positions in `moves` of the hand-overs that count, in the order they handed the
    table on: each time the earliest from whoever holds it, or the next vouched one."""
    by_from: dict[str, list[int]] = {}
    forced: list[int] = []
    for i, m in enumerate(moves):
        (forced if m.vouched else by_from.setdefault(m.frm, [])).append(i)
    heads: dict[str, int] = {}
    next_forced = 0
    holder = opened_by
    chain: list[int] = []
    while True:
        queue = by_from.get(holder, [])
        head = heads.get(holder, 0)
        own = queue[head] if head < len(queue) else None
        vouch = forced[next_forced] if next_forced < len(forced) else None
        if own is None and vouch is None:
            return chain
        i = min(x for x in (own, vouch) if x is not None)
        if i == vouch:
            next_forced += 1
        else:
            heads[holder] = head + 1
        chain.append(i)
        holder = moves[i].to


def counted_hand_overs(order: Order) -> list[HandOver]:
    """The hand-overs that count, in the order they handed the table on (see the module)."""
    moves = _moves(order)
    since: dt.datetime | None = None
    counted: list[HandOver] = []
    for i in _chain(moves, str(order.opened_by)):
        since = moves[i].at if since is None else max(since, moves[i].at)
        counted.append(HandOver(id=moves[i].id, at=since, to=moves[i].to))
    return counted


def waiter_at(order: Order, at: dt.datetime) -> UUID | None:
    """Who held the order at `at`: who opened it, then each counted hand-over's `to` from when it
    took effect (`counted_hand_overs`). Never `assigned_to`. A `to` that is no id is nobody
    (None). The app's `waiterAt`."""
    when = _ms(at)
    who = str(order.opened_by)
    for move in counted_hand_overs(order):
        if move.at > when:
            break
        who = move.to
    return canonical_staff(who)


# TODO: #1620 a manager's screen to vouch for a flagged hand-over (no screen offers one yet).
# TODO: #1622 work the chain out once per order per push, not once per named payment.
def tip_in_doubt(order: Order, staff_id: UUID | None, paid_at: dt.datetime) -> bool:
    """Review round 2 (proposed): a tip paid at `paid_at` that `waiter_at` gives to `staff_id`
    but the hand-overs leave in doubt; a payout of it to him is flagged `tip_not_theirs` (stored,
    and paid as any flagged payout). In doubt when:

    - he made a hand-over of the order from himself that the server marked and nobody vouched
      for (security review round 1: a giver who dates his hand-over ahead, or makes it with no
      PIN session, to keep the next waiter's tips);
    - a marked hand-over from him, whoever made it, is dated in his time with the table before
      the payment (a third person's "Cambiar mesero": the tips may be the receiver's);
    - a hand-over from the one who gave him the table to someone else is dated at or after the
      one that gave it to him, and does not count or is dated by the payment (skeptic review
      rounds 1 to 3: a receiver who backdates her take, two tablets handing the table on at
      once or offline, where no clock can tell which is right, or a giver's backdated cycle
      through someone else);
    - his time with the table is the last and the order's `assigned_to` names someone else (the
      floor shows another waiter: a reassign with no hand-over, or one that does not count).
    """
    if staff_id is None:
        return False
    staff, when = str(staff_id), _ms(paid_at)
    moves = _moves(order)
    chain = _chain(moves, str(order.opened_by))
    who, since, k = str(order.opened_by), None, -1
    for n, move in enumerate(counted_hand_overs(order)):
        if move.at > when:
            break
        who, since, k = move.to, move.at, n
    if who != staff:
        return False  # `pays` already flags a payout of a tip that is not his
    vouched = vouched_events(order)
    for e in order.events:
        if (
            e.kind is OrderEventKind.waiter_changed
            and e.unproven
            and e.id not in vouched
            and _end(e, "from") == staff
            and (
                str(e.by) == staff or ((since is None or since <= _ms(e.at)) and _ms(e.at) <= when)
            )
        ):
            return True
    if k >= 0:
        # skeptic review round 3: a counted one too, dated by then (a giver's backdated cycle
        # through an accomplice pushes the receiver's take past her payment)
        took, counted = moves[chain[k]], set(chain)
        if any(
            m.frm == took.frm and m.to not in (m.frm, staff) and m.at >= took.at
            and (i not in counted or m.at <= when)
            for i, m in enumerate(moves)
        ):  # fmt: skip
            return True
    # security review round 3: whatever the hand-overs say, which any tablet can add to
    return k == len(chain) - 1 and str(order.assigned_to) != staff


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
