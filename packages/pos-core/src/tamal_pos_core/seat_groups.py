"""#1695 (proposed, recommended default, waiter loop r26, design addition): "Juntar cuentas". In
Cobrar the waiter picks two or more checks of a split by dish or by seat (Asiento 3 to 6) and they
split what they owe in equal parts, also after other checks were paid.

Grouping writes no new kind of fact: every dish that belongs only to the chosen checks becomes
shared by all of them (`share_check_ids`, the line's `check` fact with its clock
`changed_at.check`, #1618), and the money rules divide those dishes as one pool, once (money rule
9). So the server merges it like any share: fact by fact, the later clock winning, any number of
devices in any order of arrival ending the same; it stores what arrives and flags a check paid
more than it now owes (`sync_conflict`), never refusing.

What stays as it is, because it truly cannot change:
- a check with a payment that stands (not reversed) is never in a group: what it was paid
  matches what it owed, and a payment is never rewritten;
- a dish shared with a check outside the group (a paid one too) keeps its share;
- in a split by seat, a dish with no seat stays shared by every check of the split;
- an equal split already divides everything equally, and one check has nobody to group with.

The tablet's twin is `apps/app/src/local/seatGroups.ts`; both read the cases in
`packages/pos-core/tests/vectors/seat_groups.json`. Ids compare in their canonical form."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

from tamal_contracts.money import counts
from tamal_contracts.pos import Order, OrderStatus, SplitMode

MAX_GROUP = 20
"""The most checks a dish is shared by (`MAX_SHARE_CHECKS` in the contract)."""

Refusal = Literal[
    "closed", "not_split", "too_few", "not_in_split", "check_paid", "nothing_to_group"
]


@dataclass(frozen=True, slots=True)
class Grouping:
    refused: Refusal | None = None
    paid_check: UUID | None = None
    """With `check_paid`: the first chosen check (by `seq`) that has a payment standing."""
    shares: dict[UUID, list[UUID]] = field(default_factory=dict)
    """Each dish whose share changes, with the chosen checks in canonical id order."""


def group_checks(order: Order, check_ids: Sequence[UUID]) -> Grouping:
    """What grouping `check_ids` writes on `order`, or why it writes nothing."""
    if order.status is not OrderStatus.open:
        return Grouping(refused="closed")
    if order.split_mode not in (SplitMode.by_item, SplitMode.by_seat):
        return Grouping(refused="not_split")
    group = set(check_ids)
    if len(group) != len(check_ids) or not 2 <= len(group) <= MAX_GROUP:
        return Grouping(refused="too_few")
    in_split = {c.id: c for c in order.checks if c.in_split}
    if not group <= in_split.keys():
        return Grouping(refused="not_in_split")
    paid = {x.check_id for x in order.payments if x.reversal is None} & group
    if paid:
        first = min(paid, key=lambda c: (in_split[c].seq, str(c)))
        return Grouping(refused="check_paid", paid_check=first)
    ids = sorted(group, key=str)
    by_seat = order.split_mode is SplitMode.by_seat
    found = False
    shares: dict[UUID, list[UUID]] = {}
    for line in order.lines:
        if not counts(line):
            continue
        if by_seat and line.seat is None and not line.share_check_ids:
            continue  # shared by every check of the split already
        if not {line.check_id, *line.share_check_ids} <= group:
            continue
        found = True
        if sorted(line.share_check_ids, key=str) != ids:
            shares[line.id] = ids
    if not found:
        return Grouping(refused="nothing_to_group")
    return Grouping(shares=shares)
