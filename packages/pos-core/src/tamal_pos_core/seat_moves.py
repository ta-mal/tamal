"""#2295 (proposed, recommended default, waiter loop r159): a dish moves to another seat.

A line's `seat` is a fact that can change, sent or not, with its own clock (`changed_at.seat`):
the later move wins, fact by fact, like a dish's check (`merge._LINE_FACTS`). It charges nothing
by itself and never reaches the kitchen again (no re-send, no void, the corte unchanged). In a
split by dish or by seat the tablet moves the dish to the check of its new seat with it (the
line's `check` fact, same instant).

A cobro is never rewritten, and the server never refuses a sale that happened. A tablet refuses a
move while a payment stands on the dish's check or on its new seat's check (`seatMove.ts`); a
tablet that had not seen the payment (offline, or the two crossed) may still push one. The server
applies it like any fact, so any number of versions in any order of arrival end the same, and
flags the order `totals_mismatch` for a person when it sees the race (`seat_moved_blind`).

The server does not keep such a move out (skeptic round 4). Whether the moving tablet had seen a
cobro is known only from what each version holds, and the server's copy holds every device's
payments merged, so any rule that undoes a move by comparing the two versions ends differently by
order of arrival. Keeping it out exactly needs each move to carry the payments it had seen and
each payment the dishes it charged (a contract change, follow-up). The flag is best effort: a
race the server sees only through an already merged copy may go unflagged (flags are sticky and
depend on what the server saw; the money never does).
"""

from collections.abc import Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderLine, SplitMode

_SPLITS = (SplitMode.by_item, SplitMode.by_seat)


def _checks_of(line: OrderLine, side: Order) -> set[UUID]:
    """The checks a version bills the line on: its check and shares, and in a split by seat, when
    it has no seat and no share, every check of that version's split (money rule 10)."""
    checks = {line.check_id, *line.share_check_ids}
    if side.split_mode is SplitMode.by_seat and line.seat is None and not line.share_check_ids:
        checks |= {check.id for check in side.checks if check.in_split}
    return checks


def _holder(old: Order, new: Order, checks: set[UUID]) -> Order | None:
    """The version that holds a payment on `checks` the other does not, reversed or not, when the
    other holds none there it lacks; None otherwise. A cobro on a check the dish is on in neither
    version is one the tablet would have let the move cross (skeptic round 5)."""
    mine = {x.id for x in old.payments if x.check_id in checks}
    theirs = {x.id for x in new.payments if x.check_id in checks}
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


def seat_moved_blind(old: Order, new: Order, merged: Mapping[UUID, OrderLine]) -> bool:
    """Whether a seat move one version made without a payment the other holds (reversed or not)
    on a check either version bills the dish on changes where the fact-by-fact merge (`merged`,
    the lines as `merge._union` joins them) bills it, against where the paying version bills it.
    Only when either version is split by dish or by seat; a seat label that keeps the dish on its
    check, and a move between checks with no cobro, are not flagged."""
    if old.split_mode not in _SPLITS and new.split_mode not in _SPLITS:
        return False
    spread = SplitMode.by_seat in (old.split_mode, new.split_mode)
    theirs = {line.id: line for line in new.lines}
    for mine in old.lines:
        other, joined = theirs.get(mine.id), merged.get(mine.id)
        if other is None or joined is None or mine.seat == other.seat:
            continue
        holder = _holder(old, new, _checks_of(mine, old) | _checks_of(other, new))
        side = None if holder is None else (mine if holder is old else other)
        if side is not None and _billed(joined, spread) != _billed(side, spread):
            return True
    return False
