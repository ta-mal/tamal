"""Every opening and close a shift received (#293 round 2; contract 03 v0.8, section 5.1 rule 6).

Two devices can send two openings or two closes of one shift. The shift keeps one of each
(the first opening, the earliest close), and `Shift.received` keeps them all, with the device
that pushed each and when the server got it, so a person can see both values and pick
(`app.pos_shift_clear_conflict`). A value counts as seen when it equals the kept one or one in
`received`; only a value never seen can hold the shift (`sync_conflict`). So a device that
pushes what it had again, also after a person cleared the shift, changes nothing.

Equal means the same facts: instants are compared as instants, and the counted denominations
as a set, so a device that lists them in another order does not hold the shift.

Nothing here touches a database: `merge.merge_shift` calls it.
"""

import datetime as dt
from collections.abc import Iterable, Sequence

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import (
    MAX_SHIFT_RECEIVED,
    Shift,
    ShiftClose,
    ShiftOpening,
    ShiftReceived,
    SyncFlag,
)
from tamal_pos_core.context import PushContext


def opening_of(shift: Shift) -> ShiftOpening:
    return ShiftOpening(
        device_id=shift.device_id,
        opened_at=shift.opened_at,
        opened_by=shift.opened_by,
        opening_float=shift.opening_float,
    )


def _canonical(close: ShiftClose) -> ShiftClose:
    counted = sorted(close.counted, key=lambda c: (c.denomination, c.count))
    return close.model_copy(update={"counted": counted})


def same_close(one: ShiftClose | None, other: ShiftClose | None) -> bool:
    if one is None or other is None:
        return one is other
    return _canonical(one) == _canonical(other)


def seen_opening(stored: Shift, opening: ShiftOpening) -> bool:
    return opening == opening_of(stored) or any(r.opening == opening for r in stored.received)


def seen_close(stored: Shift, close: ShiftClose) -> bool:
    return same_close(stored.close, close) or any(
        r.close is not None and same_close(r.close, close) for r in stored.received
    )


def _order(value: ShiftReceived) -> tuple[int, dt.datetime, dt.datetime, str]:
    if value.opening is not None:
        return (0, value.opening.opened_at, value.received_at, value.model_dump_json())
    assert value.close is not None  # ShiftReceived holds exactly one
    return (1, value.close.at, value.received_at, value.model_dump_json())


def with_received(
    had: Sequence[ShiftReceived], new: Iterable[ShiftReceived]
) -> list[ShiftReceived]:
    """What the server had, plus the new values while there is room, sorted: openings first,
    then by instant. Past `MAX_SHIFT_RECEIVED` a new value is not kept (it still holds the
    shift: a device sending many values is a reason to look, not to grow the document)."""
    kept = list(had)
    for value in new:
        if len(kept) < MAX_SHIFT_RECEIVED:
            kept.append(value)
    return sorted(kept, key=_order)


def received_now(
    pushed: Shift, ctx: PushContext, *, opening: bool, close: bool
) -> list[ShiftReceived]:
    """The pushed opening and close as received values, by the pushing device, now. The
    server's clock is `ctx.received_at`; a caller that has none (a test) gets the document's."""
    when = ctx.received_at or pushed.updated_at
    found: list[ShiftReceived] = []
    if opening:
        found.append(
            ShiftReceived(device_id=ctx.device_id, received_at=when, opening=opening_of(pushed))
        )
    if close and pushed.close is not None:
        found.append(ShiftReceived(device_id=ctx.device_id, received_at=when, close=pushed.close))
    return found


def stands_as_recount(
    stored: Shift, close: ShiftClose, ctx: PushContext, *, held: bool, proven: bool
) -> bool:
    """A new close replaces the count without holding the shift only as a qualifying recount:
    it says why (`recount_reason`), it is after the kept close, its person holds `pos.shift`
    and typed their PIN on the pushing device (`proven`), and no person has to decide first:
    the shift is not held (`held`, also by this same push) and no resolution fixed its count.
    Anything else is another close, which holds the shift."""
    resolved = stored.resolution is not None and stored.resolution.counted_cash is not None
    may_count = ctx.staff is None or Permission.pos_shift in ctx.staff.get(close.by, ())
    return (
        close.recount_reason is not None
        and stored.close is not None
        and close.at > stored.close.at
        and not held
        and SyncFlag.sync_conflict not in stored.flags
        and not resolved
        and proven
        and may_count
    )
