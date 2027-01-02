"""The openings and closes a shift received (#293; contract 03 v0.8.1, section 5.1 rule 6).

Two devices can send two openings or two closes of one shift. The shift keeps one of each
(the first opening, the earliest close), and `Shift.received` keeps each device's first and
latest of each kind, with the device that pushed it and when the server got it, so a person can
see both values and pick (`app.pos_shift_clear_conflict`), and no device can push out another's.
The standing recount is kept apart (`Shift.recount`, #362), so a shared tablet's next value
never pushes it out either. A value counts as seen when it equals the kept one, the standing
recount or one in `received`; only a value never seen can hold the shift (`sync_conflict`). So
a device that pushes what it had again, also after a person cleared the shift, changes nothing.

Equal means the same facts: instants are compared as instants, and the counted denominations
as a set, so a device that lists them in another order does not hold the shift.

Nothing here touches a database: `merge.merge_shift` calls it.
"""

import datetime as dt
from collections.abc import Iterable, Sequence
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import (
    SHIFT_RECEIVED_PER_DEVICE,
    Shift,
    ShiftClose,
    ShiftOpening,
    ShiftReceived,
    SyncFlag,
)
from tamal_pos_core.context import PushContext
from tamal_pos_core.float_fix import close_instant, standing_floats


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


def floats_the_shift_had(shift: Shift) -> set[int]:
    """Every opening float the server knows for the shift: the kept opening's, each opening a
    device sent, and the clearance's. The float a close was summed from is one of them. TM-2258:
    and each correction's that stands on its own (no flags, not dated after the kept close); a
    close summed from any other one's goes to a person (`float_fix.standing_floats`)."""
    found = {shift.opening_float}
    found.update(r.opening.opening_float for r in shift.received if r.opening is not None)
    found.update(
        standing_floats(shift.float_corrections, close_instant(shift.opened_at, shift.close))
    )
    if shift.resolution is not None:
        found.add(shift.resolution.opening_float)
    return found


def same_close(one: ShiftClose | None, other: ShiftClose | None) -> bool:
    if one is None or other is None:
        return one is other
    # A missing `opening_float` is no difference: a client from before v0.43, or one that drops
    # keys it does not know, echoes the close without it (#841). A different float is.
    if one.opening_float is None or other.opening_float is None:
        one = one.model_copy(update={"opening_float": None})
        other = other.model_copy(update={"opening_float": None})
    return _canonical(one) == _canonical(other)


def seen_opening(stored: Shift, opening: ShiftOpening) -> bool:
    return opening == opening_of(stored) or any(r.opening == opening for r in stored.received)


def values_of(shift: Shift) -> list[ShiftReceived]:
    """Every value a person can pick when they clear the shift (the held list's `received`):
    `received`, and the standing recount when a later value of its device pushed it out."""
    recount = shift.recount
    if recount is None or any(r == recount for r in shift.received):
        return list(shift.received)
    return sorted([*shift.received, recount], key=_order)


def seen_close(stored: Shift, close: ShiftClose) -> bool:
    return same_close(stored.close, close) or any(
        r.close is not None and same_close(r.close, close) for r in values_of(stored)
    )


def _instant(value: ShiftReceived) -> dt.datetime:
    if value.opening is not None:
        return value.opening.opened_at
    assert value.close is not None  # ShiftReceived holds exactly one
    return value.close.at


def _order(value: ShiftReceived) -> tuple[bool, dt.datetime, dt.datetime, str]:
    return (value.opening is None, _instant(value), value.received_at, value.model_dump_json())


def arrival(value: ShiftReceived) -> tuple[dt.datetime, dt.datetime, str]:
    """The order the server received values in: its clock, never a device's (ties, from one
    push, by the value's own instant)."""
    return (value.received_at, _instant(value), value.model_dump_json())


def _slot(value: ShiftReceived) -> tuple[UUID | None, bool]:
    """Whose value, and of which kind: each device has its own room for openings and closes."""
    return (value.device_id, value.opening is not None)


def with_received(
    had: Sequence[ShiftReceived], new: Iterable[ShiftReceived]
) -> list[ShiftReceived]:
    """What the server had plus the new values, sorted: openings first, then by instant. From
    each device it keeps, of each kind, its first value and its latest
    (`SHIFT_RECEIVED_PER_DEVICE`): a newer one replaces the device's latest, never its first nor
    another device's value, so a tablet sending many values cannot push out another tablet's
    (it still holds the shift each time: a reason to look, not to grow the document). The
    standing recount it may push out stays in `Shift.recount` (#362)."""
    kept = list(had)
    for value in new:
        same = sorted((r for r in kept if _slot(r) == _slot(value)), key=arrival)
        drop = same[1:][: max(0, len(same) + 1 - SHIFT_RECEIVED_PER_DEVICE)]
        kept = [r for r in kept if not any(r is gone for gone in drop)]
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
    stored: Shift,
    close: ShiftClose,
    ctx: PushContext,
    *,
    held: bool,
    proven: bool,
    approved: bool,
) -> bool:
    """A new close replaces the count without holding the shift only as a qualifying recount:
    it says why (`recount_reason`); it is after the kept close and after every close the
    pushing device sent before (an older one sent again is not a recount); its person is the
    one who closed the shift, with `pos.shift` and a manager's approval (`approved`, #175:
    `recount_pin.recount_approval`, since the closer saw the result), or one who may reopen
    (`pos.reopen`: a manager, owner or admin) who did not close it, and typed their PIN on the
    pushing device, as did any manager who approved it (`proven`); no person has to
    decide first: the shift is not held (`held`, also by this same push) and no resolution
    fixed its count; and when a recount already stands, it is that same person's (#363, ERMO's
    hold-clean rule of 2026-12-07: another person's recount changes money a manager already
    saw, so a person picks). Anything else is another close, which holds the shift."""
    if stored.close is None or close.recount_reason is None:
        return False
    resolved = stored.resolution is not None and stored.resolution.counted_cash is not None
    own = [r.close.at for r in values_of(stored) if r.close and r.device_id == ctx.device_id]
    is_closer = close.by == stored.close.by
    closer = is_closer and approved and _may(ctx, close.by, Permission.pos_shift)
    manager = not is_closer and _may(ctx, close.by, Permission.pos_reopen)
    standing = stored.recount.close if stored.recount is not None else None
    return (
        close.at > max([stored.close.at, *own])
        and not held
        and SyncFlag.sync_conflict not in stored.flags
        and not resolved
        and proven
        and (standing is None or standing.by == close.by)
        and (closer or manager)
    )


def _may(ctx: PushContext, who: UUID, permission: Permission) -> bool:
    """`ctx.staff` None: the caller checks nobody's permissions (a test)."""
    return ctx.staff is None or permission in ctx.staff.get(who, ())
