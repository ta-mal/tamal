"""TM-2258 (ERMO, 2027-01-01, "fondo-corregir"): a person fixes a mistyped opening float on Caja.

The shift's own `opening_float` is set once, at opening, and never changes. A correction is a
fact of its own (`Shift.float_corrections`): added by id and never rewritten, so the server keeps
the first it stored of an id, its flags too, and any order of arrival ends the same.

The float that stands (`standing_float`): a person's resolution (the office's clearance wins, as
before), else the latest correction with no flags (by `at`, then id as text), else the shift's.

The server judges a correction once, when it first stores it (`judged`). It stands only when its
person may reopen (`pos.reopen`: a manager, an owner or an admin) and names no one, or when a
manager who may reopen allowed it with their PIN (`authorized_by` and a proof of this very
correction: `tamal_contracts.pin.float_correction_authorization_message`, over the reason as the
tablet sent it, before #912 masks it); in both cases its person typed their PIN on the pushing
device (`identity.all_proven`), before the count was signed (`shift_closed` otherwise) and
inside the clock's tolerance (`clock_skew` otherwise). Anything else is stored with its own flags,
the record of the attempt, and never stands; flags a device sends are ignored. The shift's flags
follow the list on every push (`shift_flags`); a close may be summed only from a correction that
stands (`standing_floats`).

It is no cash movement: nothing here writes one. The tablet works the same float out by the same
rule (`apps/app/src/local/shiftRules.ts`, `standingFloat`). Nothing here touches a database.
"""

import datetime as dt
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import FLOAT_CORRECTIONS_MAX, FloatCorrection, Shift, SyncFlag
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.identity import Act, at_an_edge, float_correction_act

FLOAT_FIXER = Permission.pos_reopen
"""Who may correct a float alone, or allow another person's correction with their PIN."""


def _order(correction: FloatCorrection) -> tuple[object, str]:
    return (correction.at, str(correction.id))


def standing_correction(shift: Shift) -> FloatCorrection | None:
    """The correction the float comes from: none while a resolution stands, else the latest one
    with no flags, by `at` and then id as text."""
    if shift.resolution is not None:
        return None
    clean = [c for c in shift.float_corrections if not c.flags]
    return max(clean, key=_order, default=None)


def _may(ctx: PushContext, who: UUID) -> bool:
    """`ctx.staff` None: the caller checks nobody's permissions (a test)."""
    return ctx.staff is None or FLOAT_FIXER in ctx.staff.get(who, ())


@dataclass(frozen=True)
class ShiftTimes:
    """What bounds a new correction in time (review of TM-2258). `held_closed`: the server held
    the shift closed before this push; `close_at`: the instant of the close this push keeps, when
    the server held none; `opened_at`: the kept opening's."""

    opened_at: dt.datetime
    held_closed: bool = False
    close_at: dt.datetime | None = None


def _timing_flags(
    correction: FloatCorrection, times: ShiftTimes, ctx: PushContext
) -> set[SyncFlag]:
    """`shift_closed`: the count was signed before it (the office clears such a float, #718);
    `clock_skew`: made long before the opening (twice the tolerance: two tablets each within it
    can be that far apart, as #1092) or after the server's clock (by more than the tolerance)."""
    flags: set[SyncFlag] = set()
    at = correction.at
    if times.held_closed or (times.close_at is not None and at > times.close_at):
        flags.add(SyncFlag.shift_closed)
    tolerance = ctx.clock_skew_tolerance
    if not at_an_edge(times.opened_at) and at < times.opened_at - 2 * tolerance:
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
    times: ShiftTimes | None = None,
) -> list[SyncFlag]:
    """The flags a new correction is stored with (empty: it stands). `unproven` is the merge's
    identity check (`merge._unproven` with the push's context); `typed` the correction as the
    device sent it, when `correction` is its masked copy (#912); `times` what bounds it in time
    (None: nothing does, a test of the rest)."""
    flags: set[SyncFlag] = set() if times is None else _timing_flags(correction, times, ctx)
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
    room = max(0, FLOAT_CORRECTIONS_MAX - len(held))
    kept = [c.model_copy(update={"flags": flags_of(c)}) for c in fresh[:room]]
    return sorted([*held, *kept], key=_order), len(fresh) > room


def standing_floats(corrections: Iterable[FloatCorrection]) -> set[int]:
    """The floats of the corrections that stand on their own (no flags): a close may be summed
    from one of them. A flagged one's float is no float the shift had (review of TM-2258): a
    close summed from it goes to a person (`totals_mismatch`)."""
    return {c.opening_float for c in corrections if not c.flags}


def shift_flags(shift: Shift) -> set[SyncFlag]:
    """What the corrections say of the shift, worked out from the document on every push:
    `float_corrected` when the float that stands comes from a correction (never while a
    resolution stands: the office's clearance wins), and each flag any of them carries."""
    found: set[SyncFlag] = set()
    for correction in shift.float_corrections:
        found |= set(correction.flags)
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
