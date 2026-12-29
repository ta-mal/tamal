"""#2018 (proposed, recommended default, waiter loop r103, design addition to 08 section 5.5):
"Dividir" after a check was paid, and a dish "al centro".

A family lunch: the grandparents pay their check first, then the other seats regroup by family and
share a flan. Before #2018 the split was fixed once a cobro stood. Now the split sheet's "Por
platillo" still works on what is not paid:

- a check with a payment that stands, and every dish on it or shared with it, stays exactly as it
  is (a payment is never rewritten, #1695's rule): such a dish never moves, no dish moves onto or
  is shared with such a check, and the check keeps its id and its number;
- the other dishes go on any check with no payment standing, whole or shared ("Compartir": the
  money rules divide a shared dish evenly, the first check by `seq` taking the leftover centavos,
  money rule 9);
- a check left with no dish drops when it comes after every check that must stay (one a payment
  points at, a reversed one too, or one that shares a dish with a paid check), so nothing that must
  stay changes its number; an empty check before one of those is refused. Before any payment this
  is every empty check (seat 2's dish put on check 1 needs no "Una parte menos").

Refused after a cobro: an equal split (every check shares every dish, the paid one too), a cobro on
a check the split no longer has (`in_split` false: a manager settles it, contract 5.1 rule 4), a
split by seat that still has a dish with no seat and no share (the split shares it with the paid
check), and
a check paid in part (its cobro is not finished; the server's `moved_onto_paid` reads a split made
after a cobro on a check that still owes as two tablets that crossed).

A new dish with no seat ("Mesa", al centro) on a split by dish or by seat is shared by every check
of the split with no payment standing (`center_checks`), never put whole on one check nor on a paid
one; before any payment a split by seat shares it already (money rule 10), so it needs no share.

Nothing new is stored: a regroup is a split (contract client rule 5.3.5), a share is the line's
`check` fact. The server merges both as ever, never refusing. The tablet's twin is
`apps/app/src/local/regroup.ts`; both read `packages/pos-core/tests/vectors/regroup.json`. Ids
compare in their canonical form."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

from tamal_contracts.money import counts
from tamal_contracts.pos import Check, CheckStatus, Order, OrderLine, OrderStatus, SplitMode

MAX_CHECKS = 20
"""The most checks a split has (`MAX_CHECKS` on the tablet)."""

Refusal = Literal[
    "closed",
    "not_split",
    "paid_outside",
    "seat_shared",
    "check_owing",
    "invalid_parts",
    "drops_paid",
    "line_paid",
    "check_paid",
    "line_without_check",
    "empty_check",
]


@dataclass(frozen=True, slots=True)
class Regroup:
    refused: Refusal | None = None
    seq: int | None = None
    """The number in the sheet of the check a refusal names: the paid one (`check_owing`,
    `drops_paid`, `line_paid`, `check_paid`) or the empty one (`empty_check`)."""
    count: int = 0
    """How many checks the split has once the empty ones drop."""
    places: dict[UUID, tuple[int, tuple[int, ...]]] = field(default_factory=dict)
    """Each counting dish: its check number and the check numbers that share it (none: its own)."""


def _in_split(order: Order) -> list[Check]:
    return sorted((c for c in order.checks if c.in_split), key=lambda c: (c.seq, str(c.id)))


def _standing(order: Order) -> set[UUID]:
    """The checks a payment that stands (not reversed) points at."""
    return {x.check_id for x in order.payments if x.reversal is None}


def _holders(line: OrderLine) -> set[UUID]:
    return {line.check_id, *line.share_check_ids}


def blocked(order: Order) -> tuple[Refusal, int | None] | None:
    """Why the split sheet cannot split this order at all, or None."""
    if order.status is not OrderStatus.open:
        return ("closed", None)
    standing = _standing(order)
    if not standing:
        return None
    if order.split_mode not in (SplitMode.by_item, SplitMode.by_seat):
        return ("not_split", None)
    # A payment (a reversed one too) on a check the split dropped: a new split would drop the check
    # a payment points at, and a cobro there is a manager's to settle.
    if {x.check_id for x in order.payments} - {c.id for c in order.checks if c.in_split}:
        return ("paid_outside", None)
    if order.split_mode is SplitMode.by_seat and any(
        counts(x) and x.seat is None and not x.share_check_ids for x in order.lines
    ):
        return ("seat_shared", None)
    owing = [
        n
        for n, c in enumerate(_in_split(order), 1)
        if c.id in standing and c.status is not CheckStatus.paid
    ]
    if owing:
        return ("check_owing", owing[0])
    return None


def regroup(
    order: Order,
    count: int,
    placement: Mapping[UUID, int],
    shares: Mapping[UUID, Sequence[int]],
) -> Regroup:
    """What the split sheet's "Por platillo" saves for `count` checks, each dish on the check
    number `placement` gives or shared by the check numbers `shares` gives, or why not."""
    stop = blocked(order)
    if stop is not None:
        return Regroup(refused=stop[0], seq=stop[1])
    if not 2 <= count <= MAX_CHECKS:
        return Regroup(refused="invalid_parts")
    kept = _in_split(order)
    position = {c.id: n for n, c in enumerate(kept, 1)}
    standing = _standing(order)
    lines = [x for x in order.lines if counts(x)]
    frozen = {x.id for x in lines if _holders(x) & standing}
    pinned = {position[x.check_id] for x in order.payments if x.check_id in position}
    for x in lines:
        if x.id in frozen:
            pinned |= {position[c] for c in _holders(x) if c in position}
    beyond = sorted(n for n in pinned if n > count)
    if beyond:
        return Regroup(refused="drops_paid", seq=beyond[0])
    paid_at = {position[c] for c in standing if c in position}
    chosen: dict[UUID, tuple[int, tuple[int, ...]]] = {}
    for x in lines:
        if x.id in frozen:
            now_shares = tuple(sorted(position.get(c, 0) for c in x.share_check_ids))
            now = (position.get(x.check_id, 0), now_shares if len(now_shares) > 1 else ())
            asked = tuple(sorted(shares.get(x.id, ())))
            same = asked == now[1] if asked else (not now[1] and placement.get(x.id) == now[0])
            # A holder the split dropped (0) cannot be kept in a new split: the dish stays.
            if not same or 0 in (now[0], *now[1]):
                return Regroup(
                    refused="line_paid",
                    seq=min({position[c] for c in _holders(x) if c in position} & paid_at),
                )
            chosen[x.id] = now
            continue
        asked_shares = list(shares.get(x.id, ()))
        if asked_shares:
            seqs = sorted(set(asked_shares))
            if (
                len(seqs) < 2
                or len(seqs) != len(asked_shares)
                or not all(1 <= s <= count for s in seqs)
            ):
                return Regroup(refused="line_without_check")
            targets = set(seqs)
            chosen[x.id] = (seqs[0], tuple(seqs))
        else:
            seq = placement.get(x.id)
            if seq is None or not 1 <= seq <= count:
                return Regroup(refused="line_without_check")
            targets = {seq}
            chosen[x.id] = (seq, ())
        if targets & paid_at:
            return Regroup(refused="check_paid", seq=min(targets & paid_at))
    used = set(pinned)
    for home, together in chosen.values():
        used |= {home, *together}
    last_pinned = max(pinned, default=0)
    empty = [n for n in range(1, count + 1) if n not in used]
    early = [n for n in empty if n <= last_pinned]
    if early:
        return Regroup(refused="empty_check", seq=early[0])
    renumber: dict[int, int] = {}
    for n in range(1, count + 1):
        if n in used:
            renumber[n] = len(renumber) + 1
    if len(renumber) < 2:
        return Regroup(refused="empty_check", seq=empty[0] if empty else None)
    places = {
        line_id: (renumber[seq], tuple(renumber[s] for s in seqs))
        for line_id, (seq, seqs) in chosen.items()
    }
    return Regroup(count=len(renumber), places=places)


def center_checks(order: Order) -> list[UUID]:
    """The checks a new dish with no seat is shared by, in canonical id order: every check of a
    split by dish or by seat with no payment standing, when there are two or more. Empty when it
    is no share: not split by dish or seat, a split by seat with no payment (the split shares it
    already), or fewer than two such checks (it goes whole on the one left)."""
    if order.status is not OrderStatus.open:
        return []
    if order.split_mode not in (SplitMode.by_item, SplitMode.by_seat):
        return []
    standing = _standing(order)
    if order.split_mode is SplitMode.by_seat and not standing:
        return []
    free = [c.id for c in _in_split(order) if c.id not in standing]
    return sorted(free, key=str) if len(free) >= 2 else []
