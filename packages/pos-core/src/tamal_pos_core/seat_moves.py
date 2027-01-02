"""#2295 (proposed, recommended default, waiter loop r159): a dish moves to another seat.

A line's `seat` is a fact that can change, sent or not, with its own clock (`changed_at.seat`):
the later move wins, fact by fact, like a dish's check (`merge._LINE_FACTS`). It charges nothing
by itself and never reaches the kitchen again (no re-send, no void, the corte unchanged). In a
split by dish or by seat the tablet moves the dish to the check of its new seat with it (the
line's `check` fact, same instant).

A cobro is never rewritten, and the server never refuses a sale that happened. A tablet refuses a
move while a payment stands on the dish's check or on its new seat's check; a tablet that had not
seen the payment (offline, or the two crossed) may still push one. Then, when either version is
split by dish or by seat (the only splits where a seat or its check decides who pays), the two
versions of the line disagree on the seat, one version holds a payment of the order the other
does not (and not the reverse), and the fact-by-fact merge would bill the dish elsewhere than
that version does (another check, other shares, or in a split by seat spread over every check
or no longer), the version that holds the payment keeps the line's seat and its check, with
their clocks. The other side's move is not applied; the order is stored and flagged
`totals_mismatch` (sticky: the moving tablet's amounts are not the server's). A move that bills
the dish where it was (a seat label in a split by dish) stands.

It reads only what the two versions hold, so any order of arrival ends the same: the payment and
the old seat travel together in the paying tablet's copy, whichever reaches the server first. A
payment counts as held whether or not it was reversed since, because a reversal reaches the
server on its own (skeptic round 1), and wherever it was taken, because where the dish was when
it was taken is gone once a later version moved it (skeptic round 3: reading only the checks the
dish is on now let the server's history decide). So a move made without seeing every cobro of
the order is kept out whenever it would change who pays the dish; a tablet that sees them moves
it again. A tablet that saw the move before it charged holds the moved seat with its payment, so
its cobro keeps the move. When both versions hold the same payments, or each holds one the other
lacks, the later clock wins as for any fact.
"""

from collections.abc import Mapping, Sequence
from uuid import UUID

from tamal_contracts.pos import Order, OrderLine, SplitMode

_SPLITS = (SplitMode.by_item, SplitMode.by_seat)


def _holder(old: Order, new: Order) -> Order | None:
    """The version that holds a payment the other does not, reversed or not and on any check,
    when the other holds none it lacks; None otherwise (skeptic rounds 1 and 3)."""
    mine, theirs = {x.id for x in old.payments}, {x.id for x in new.payments}
    if mine - theirs and not theirs - mine:
        return old
    if theirs - mine and not mine - theirs:
        return new
    return None


def _billed(line: OrderLine, spread_seatless: bool) -> tuple[UUID, tuple[UUID, ...], bool]:
    """Where the line is billed: its check, its shares, and, in a split by seat, whether it has
    no seat and no share and so is spread over every check (money rule 10). Its seat alone bills
    nothing in a split by dish (skeptic round 3)."""
    shares = tuple(sorted(line.share_check_ids))
    spread = spread_seatless and line.seat is None and not shares
    return line.check_id, shares, spread


def paid_seats_kept(
    old: Order, new: Order, merged: Mapping[UUID, OrderLine]
) -> dict[UUID, OrderLine]:
    """The lines whose seat move the merge must not apply, each with the version that keeps its
    seat and check: the one that holds a payment (reversed or not, on any check) the other does
    not, whenever the fact-by-fact merge (`merged`, the lines as `merge._union` joins them) would
    bill the dish elsewhere than that version does, whichever clocks the other sent (security
    round 2). Only when either version is split by dish or by seat. Empty when no seat move would
    change who pays across a payment."""
    if old.split_mode not in _SPLITS and new.split_mode not in _SPLITS:
        return {}
    holder = _holder(old, new)
    if holder is None:
        return {}
    spread = SplitMode.by_seat in (old.split_mode, new.split_mode)
    theirs = {line.id: line for line in new.lines}
    held = {line.id: line for line in holder.lines}
    kept: dict[UUID, OrderLine] = {}
    for mine in old.lines:
        other, joined, side = theirs.get(mine.id), merged.get(mine.id), held.get(mine.id)
        if other is None or joined is None or side is None or mine.seat == other.seat:
            continue
        if _billed(joined, spread) != _billed(side, spread):
            kept[mine.id] = side
    return kept


def with_paid_seats(lines: Sequence[OrderLine], kept: dict[UUID, OrderLine]) -> list[OrderLine]:
    """The merged lines with each kept line's seat and check, and their clocks, from the version
    that holds the payment. A line whose merge already gives that seat is returned as it is."""

    def keep(line: OrderLine) -> OrderLine:
        side = kept.get(line.id)
        if side is None:
            return line
        clocks = line.changed_at.model_copy(
            update={"seat": side.changed_at.seat, "check": side.changed_at.check}
        )
        return line.model_copy(
            update={
                "seat": side.seat,
                "check_id": side.check_id,
                "share_check_ids": side.share_check_ids,
                "changed_at": clocks,
            }
        )

    return [keep(line) for line in lines]
