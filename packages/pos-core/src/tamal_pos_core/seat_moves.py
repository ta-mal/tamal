"""#2295 (proposed, recommended default, waiter loop r159): a dish moves to another seat.

A line's `seat` is a fact that can change, sent or not, with its own clock (`changed_at.seat`):
the later move wins, fact by fact, like a dish's check (`merge._LINE_FACTS`). It charges nothing
by itself and never reaches the kitchen again (no re-send, no void, the corte unchanged). In a
split by dish or by seat the tablet moves the dish to the check of its new seat with it (the
line's `check` fact, same instant).

A cobro is never rewritten, and the server never refuses a sale that happened. A tablet refuses a
move while a payment stands on the dish's check or on its new seat's check; a tablet that had not
seen the payment (offline, or the two crossed) may still push one. Then, in a split by dish or by
seat (the only splits where a seat or its check decides who pays), when the two versions of the
line disagree on the seat, and a payment that stands on a check the line is on in either version
is held by one version and not the other, the version that holds the payment keeps the line's
seat and its check, with their clocks. The other side's move is not applied; the order is stored
and flagged `totals_mismatch` (sticky: the moving tablet's amounts are not the server's).

It reads only what the two versions hold, so any order of arrival ends the same: the payment and
the old seat travel together in the paying tablet's copy, whichever reaches the server first. A
tablet that saw the move before it charged holds the moved seat with its payment, so its cobro
keeps the move. A reversed payment stands on nothing. When both versions hold the payment (the
mover saw it and broke the tablet's rule) or neither does, the later clock wins as for any fact.
"""

import json
from collections.abc import Sequence
from uuid import UUID

from tamal_contracts.pos import Order, OrderLine, Payment, SplitMode

_SPLITS = (SplitMode.by_item, SplitMode.by_seat)


def _checks_of(line: OrderLine, side: Order, split_mode: SplitMode) -> set[UUID]:
    """The checks the line is on in one version: its check and its shares, and in a split by
    seat, when it has no seat and no share, every check of that version's split (money rule 10
    divides it among them)."""
    checks = {line.check_id, *line.share_check_ids}
    if split_mode is SplitMode.by_seat and line.seat is None and not line.share_check_ids:
        checks |= {check.id for check in side.checks if check.in_split}
    return checks


def _standing_on(checks: set[UUID], payments: Sequence[Payment]) -> set[UUID]:
    """The ids of the payments that stand (not reversed, as merged) on any of `checks`."""
    return {x.id for x in payments if x.reversal is None and x.check_id in checks}


def _kept_side(
    old: OrderLine, new: OrderLine, held: tuple[set[UUID], set[UUID]], standing: set[UUID]
) -> OrderLine | None:
    """The version of the line whose payment the other never saw, or None."""
    old_only = (standing & held[0]) - held[1]
    new_only = (standing & held[1]) - held[0]
    if old_only and not new_only:
        return old
    if new_only and not old_only:
        return new
    return None


def _seat_text(line: OrderLine) -> str:
    return json.dumps({"seat": line.seat}, sort_keys=True)


def _moved_last(old: OrderLine, new: OrderLine) -> OrderLine:
    """The version whose seat the later clock picks (`merge._last_written`: no clock is older than
    any; equal clocks, the value that sorts last as text)."""
    a, b = old.changed_at.seat, new.changed_at.seat
    if a != b:
        return new if b is not None and (a is None or b > a) else old
    return new if _seat_text(new) > _seat_text(old) else old


def paid_seats_kept(
    old: Order, new: Order, split_mode: SplitMode, payments: Sequence[Payment]
) -> dict[UUID, OrderLine]:
    """The lines whose seat move the merge must not apply, each with the version that keeps its
    seat and check: the one that holds a payment standing on the line's checks which the other
    version does not, when the other's seat is the one the later clock would pick. `split_mode`
    and `payments` are the merged order's. Empty when no seat moved across a payment."""
    if split_mode not in _SPLITS:
        return {}
    held = ({x.id for x in old.payments}, {x.id for x in new.payments})
    theirs = {line.id: line for line in new.lines}
    kept: dict[UUID, OrderLine] = {}
    for mine in old.lines:
        other = theirs.get(mine.id)
        if other is None or mine.seat == other.seat:
            continue
        checks = _checks_of(mine, old, split_mode) | _checks_of(other, new, split_mode)
        side = _kept_side(mine, other, held, _standing_on(checks, payments))
        if side is not None and _moved_last(mine, other) is not side:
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
