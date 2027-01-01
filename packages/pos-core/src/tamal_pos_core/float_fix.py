"""TM-2258 (ERMO, 2027-01-01, "fondo-corregir"): a person fixes a mistyped opening float on Caja.

The shift's own `opening_float` is set once, at opening, and never changes. A correction is a
fact of its own (`Shift.float_corrections`): added by id and never rewritten, so the server keeps
the first it stored of an id, its flags too.

The float that stands (`standing_float`): a person's resolution (the office's clearance wins, as
before), else the latest correction with no flags and not dated after the kept close (by `at`,
then id as text; none while the kept close is dated before the opening), else the shift's.

The server judges a correction once, when it first stores it (`judged`). It may stand only when
its person may reopen (`pos.reopen`: a manager, an owner or an admin) and names no one, or when a
manager who may reopen allowed it with their PIN (`authorized_by` and a proof of this very
correction: `tamal_contracts.pin.float_correction_authorization_message`, over the reason as the
tablet sent it, before #912 masks it); in both cases its person typed their PIN on the pushing
device (`identity.all_proven`), inside the clock's tolerance (`clock_skew` otherwise). Anything
else is stored with its own flags, the record of the attempt, and never stands; flags a device
sends are ignored. A correction dated after the kept close's `at` never stands, read from the
document on every merge (review round 2), and none does while the close's own instant is unusable
(dated before the opening). Security review round 3: the device's clock alone never decides
whether one came after the count, so a correction new to the server once it holds a close, or
pushed with a first close it cannot place in time, is stored flagged `shift_closed`
(`closed_on_arrival`) and never stands. So a correction counts only when it reached the server
before the close or with it; which of two devices' pushes arrived first then matters, and the
office clears a float held that way. The shift's flags follow the list on every push
(`shift_flags`: `shift_closed` while one is dated after the close, or any is held under a close
dated before the opening, and each correction's own flags); a close may be summed only
from a correction that stands (`standing_floats`).

It is no cash movement: nothing here writes one. The tablet works the same float out by the same
rule (`apps/app/src/local/shiftRules.ts`, `standingFloat`). Nothing here touches a database.
"""

import datetime as dt
from collections.abc import Callable, Iterable, Mapping, Sequence
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import (
    FLOAT_CORRECTIONS_MAX,
    FloatCorrection,
    Shift,
    ShiftClose,
    SyncFlag,
)
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.identity import Act, at_an_edge, float_correction_act

FLOAT_FIXER = Permission.pos_reopen
"""Who may correct a float alone, or allow another person's correction with their PIN."""


def _order(correction: FloatCorrection) -> tuple[object, str]:
    return (correction.at, str(correction.id))


NOTHING_COUNTS = dt.datetime.min.replace(tzinfo=dt.UTC)
"""The instant of a close whose own is unusable: every correction is after it, so none counts."""


def close_instant(opened_at: dt.datetime, close: ShiftClose | None) -> dt.datetime | None:
    """The instant a correction must not be later than (review round 2 of TM-2258): the close's
    `at`. None with no close. A close dated before the opening (a reset clock, #296, or one just
    within the tolerance) has an unusable instant: `NOTHING_COUNTS`, so no correction counts
    (security review round 3: fail closed; the office clears the float)."""
    if close is None:
        return None
    return NOTHING_COUNTS if close.at < opened_at else close.at


def _after(correction: FloatCorrection, before: dt.datetime | None) -> bool:
    if before is None:
        return False
    return before == NOTHING_COUNTS or correction.at > before


def closed_on_arrival(
    stored: Shift | None, pushed_close: ShiftClose | None, opened_at: dt.datetime, ctx: PushContext
) -> bool:
    """Whether a correction new to the server in this push comes too late to count (security
    review round 3 of TM-2258; CLAUDE.md: a time window is enforced by the server, never by the
    device's clock alone): the server already holds a close for the shift, whatever the
    correction's device time; or this push brings the first close and its instant is unusable
    (dated before the opening, or past the server's clock by more than the tolerance). Such a
    correction is stored flagged `shift_closed` and never counts. A correction the server held
    before any close arrived is judged by the document rule alone (`standing_correction`)."""
    if stored is not None and stored.close is not None:
        return True
    if pushed_close is None:
        return False
    if pushed_close.at < opened_at:
        return True
    limit = ctx.clock_skew_tolerance
    return ctx.received_at is not None and pushed_close.at > ctx.received_at + limit


def _counts(correction: FloatCorrection, before: dt.datetime | None) -> bool:
    """A correction stands on its own: no flags of its own and not dated after `before` (the
    kept close's instant: the count was signed; the office clears such a float, #718)."""
    return not correction.flags and not _after(correction, before)


def standing_correction(shift: Shift) -> FloatCorrection | None:
    """The correction the float comes from: none while a resolution stands, else the latest one
    with no flags and not dated after the kept close, by `at` and then id as text; none while the
    kept close is dated before the opening (`close_instant`). Read from the document; a
    correction that came too late carries its own `shift_closed` (`closed_on_arrival`)."""
    if shift.resolution is not None:
        return None
    before = close_instant(shift.opened_at, shift.close)
    standing = [c for c in shift.float_corrections if _counts(c, before)]
    return max(standing, key=_order, default=None)


def _may(ctx: PushContext, who: UUID) -> bool:
    """`ctx.staff` None: the caller checks nobody's permissions (a test)."""
    return ctx.staff is None or FLOAT_FIXER in ctx.staff.get(who, ())


def _timing_flags(
    correction: FloatCorrection, opened_at: dt.datetime, ctx: PushContext
) -> set[SyncFlag]:
    """`clock_skew`: made long before the opening (twice the tolerance: two tablets each within it
    can be that far apart, as #1092), unless the opening itself is dated past the server's clock
    (then its clock is the wrong one, as `merge._before`), or after the server's clock (by more
    than the tolerance). Whether it is after the close is judged apart: from the document
    (`standing_correction`) and, by the server's clock, at arrival (`closed_on_arrival`)."""
    flags: set[SyncFlag] = set()
    at = correction.at
    tolerance = ctx.clock_skew_tolerance
    opening_ahead = ctx.received_at is not None and opened_at - ctx.received_at > tolerance
    if not at_an_edge(opened_at) and not opening_ahead and at < opened_at - 2 * tolerance:
        flags.add(SyncFlag.clock_skew)
    if ctx.received_at is not None and at > ctx.received_at + tolerance:
        flags.add(SyncFlag.clock_skew)
    return flags


def correction_flags(
    shift_id: UUID,
    correction: FloatCorrection,
    ctx: PushContext,
    unproven: Callable[[list[Act]], bool],
    typed: FloatCorrection | None = None,
    opened_at: dt.datetime | None = None,
    *,
    closed: bool = False,
) -> list[SyncFlag]:
    """The flags a new correction is stored with (empty: it may stand). `unproven` is the merge's
    identity check (`merge._unproven` with the push's context); `typed` the correction as the
    device sent it, when `correction` is its masked copy (#912); `opened_at` the kept opening's,
    which bounds it in time with the server's clock (None: nothing does, a test of the rest);
    `closed`: it came too late to count (`closed_on_arrival`), so `shift_closed`."""
    flags = set() if opened_at is None else _timing_flags(correction, opened_at, ctx)
    if closed:
        flags.add(SyncFlag.shift_closed)
    # TODO: #2268 a manager's own correction rides on her PIN session alone, with no proof of it
    approver = correction.authorized_by
    if not _may(ctx, correction.by if approver is None else approver):
        flags.add(SyncFlag.permission_missing)
    if ctx.proof_keys is not UNCHECKED:
        # A proof with no manager named stands behind nothing; a manager named with no proof does
        # not check in `all_proven` either.
        stray = approver is None and correction.authorization_proof is not None
        if stray or unproven([float_correction_act(shift_id, correction, typed)]):
            flags.add(SyncFlag.identity_unverified)
    return [f for f in SyncFlag if f in flags]


def judged(
    held: Sequence[FloatCorrection],
    pushed: Iterable[FloatCorrection],
    flags_of: Callable[[FloatCorrection], list[SyncFlag]],
) -> tuple[list[FloatCorrection], bool]:
    """The held corrections, exactly as stored, and the pushed ones the server does not hold yet,
    each with the flags `flags_of` gives it (what the device sent is ignored), sorted by `at` and
    id. Past `FLOAT_CORRECTIONS_MAX` the held ones stay and the new ones that do not fit (by `at`,
    id) are dropped; the second value says whether any was."""
    ids = {c.id for c in held}
    new: dict[UUID, FloatCorrection] = {}
    for correction in pushed:
        if correction.id not in ids:
            new.setdefault(correction.id, correction)
    fresh = sorted(new.values(), key=_order)
    # TODO: #2268 the cap counts flagged corrections too, so flagged attempts can fill it
    room = max(0, FLOAT_CORRECTIONS_MAX - len(held))
    kept = [c.model_copy(update={"flags": flags_of(c)}) for c in fresh[:room]]
    return sorted([*held, *kept], key=_order), len(fresh) > room


def standing_floats(
    corrections: Iterable[FloatCorrection], before: dt.datetime | None = None
) -> set[int]:
    """The floats of the corrections that stand on their own (no flags, not dated after
    `before`, the close's instant: `close_instant`): a close may be summed from one of them. A
    flagged one's float, or one made after the count, is no float the shift had (review of
    TM-2258): a close summed from it goes to a person (`totals_mismatch`)."""
    return {c.opening_float for c in corrections if _counts(c, before)}


def shift_flags(shift: Shift) -> set[SyncFlag]:
    """What the corrections say of the shift, worked out from the document on every push:
    `float_corrected` when the float that stands comes from a correction (never while a
    resolution stands: the office's clearance wins), `shift_closed` while one is dated after the
    kept close or any is held under a close dated before the opening (the office clears the
    float), and each flag any of them carries (`shift_closed` too, when it came too late)."""
    found: set[SyncFlag] = set()
    before = close_instant(shift.opened_at, shift.close)
    for correction in shift.float_corrections:
        found |= set(correction.flags)
        if _after(correction, before):
            found.add(SyncFlag.shift_closed)
    if standing_correction(shift) is not None:
        found.add(SyncFlag.float_corrected)
    return found & {
        SyncFlag.float_corrected,
        SyncFlag.permission_missing,
        SyncFlag.identity_unverified,
        SyncFlag.shift_closed,
        SyncFlag.clock_skew,
    }


def typed_by_id(corrections: Iterable[FloatCorrection]) -> Mapping[UUID, FloatCorrection]:
    """The corrections as the device sent them, by id (the first of an id named twice)."""
    found: dict[UUID, FloatCorrection] = {}
    for correction in corrections:
        found.setdefault(correction.id, correction)
    return found
