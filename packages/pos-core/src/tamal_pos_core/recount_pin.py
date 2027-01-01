"""#175 (proposed, recommended default "recontar-pin"; design 08 section 6.2): a new count of a
closed drawer by the person who closed it needs a manager's PIN.

The close shows its closer "Debía haber" and the difference, so the closer could count, see they
are short, and change the count. Their recount therefore stands only when someone else who may
reopen (`pos.reopen`: a manager, an owner or an admin) allowed it with their PIN
(`ShiftClose.authorized_by` and its proof, `tamal_contracts.pin.recount_authorization_message`).
A manager counting their own shift is its closer: another manager allows it. A manager counting
another person's shift saw no result of their own and needs no second PIN (#363, as before).

The first count is the kept close (`Shift.close`: the earliest, set once); each recount is kept
beside it (`Shift.recount`, `Shift.received`), and the corte prints them together with who
allowed each one.

The server enforces it (`shift_values.stands_as_recount`, `flags`), the tablet asks for the PIN
by it (`apps/app/src/local/recountPin.ts`); both test themselves against the contract's cases
(`packages/api-contracts/vectors/recount_pin.json`). Nothing here touches a database.

TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): a closer who may
reopen and is the only active person of the location with a PIN who may (`alone_at_location`,
from the server's own staff records as the push arrives, never the tablet's word) allows her own
recount with her own PIN (`RecountApproval.self_approved`). Anyone else's self-allowed recount is
refused before it is stored (`refuses_self_recount`): a manager's act that has not happened yet,
not a sale. The corte names such a recount and Alertas lists it (`recounted_alone`).
"""

from collections.abc import Collection, Mapping
from enum import StrEnum
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Shift, ShiftClose
from tamal_pos_core.context import PushContext
from tamal_pos_core.shift_values import same_close, seen_close, values_of

RECOUNT_APPROVER = Permission.pos_reopen
"""Who may allow the closer's recount: whoever may reopen, other than the closer."""


class RecountApproval(StrEnum):
    not_needed = "not_needed"
    """Not the closer's recount: the existing rule decides (`pos.reopen`)."""
    approved = "approved"
    """The closer's recount, allowed by someone else who may reopen (the proof is checked apart:
    `identity.all_proven`)."""
    missing = "missing"
    """The closer's recount with no manager named."""
    not_allowed = "not_allowed"
    """The closer's recount allowed by someone who may not reopen (the closer included, when
    she may not)."""
    self_approved = "self_approved"
    """TM-2264: the closer's recount allowed by the closer, who may reopen. The server stores
    one only after `refuses_self_recount` found her alone at the location as it arrived, so a
    stored one stands; the corte and Alertas name it (`recounted_alone`)."""


def needs_manager(recounter: UUID, closer: UUID) -> bool:
    """The closer saw the result of their own count: only then is a manager's PIN needed."""
    return recounter == closer


def _reopens(permissions: Collection[Permission | str]) -> bool:
    return any(str(p) == RECOUNT_APPROVER.value for p in permissions)


def may_approve(approver: UUID, closer: UUID, permissions: Collection[Permission | str]) -> bool:
    return approver != closer and _reopens(permissions)


def recount_approval(
    close: ShiftClose, closer: UUID, staff: Mapping[UUID, Collection[Permission]] | None
) -> RecountApproval:
    """How the recount `close` of a shift closed by `closer` is allowed. `staff` None: the
    caller checks nobody's permissions (a test), so only the shape is read."""
    if not needs_manager(close.by, closer):
        return RecountApproval.not_needed
    approver = close.authorized_by
    if approver is None:
        return RecountApproval.missing
    permissions = (RECOUNT_APPROVER,) if staff is None else staff.get(approver, ())
    if approver == closer:
        return (
            RecountApproval.self_approved if _reopens(permissions) else RecountApproval.not_allowed
        )
    if not may_approve(approver, closer, permissions):
        return RecountApproval.not_allowed
    return RecountApproval.approved


def alone_at_location(closer: UUID, ctx: PushContext) -> bool:
    """TM-2264: the server's records as the push arrives say `closer` is the only active person
    of the location with a PIN who may reopen: she may, she has a PIN, and nobody else who may
    has one. `ctx.pin_holders` is the location's active people with a PIN on record, read from
    the server's own rows, never from the keys it could open (a person whose key does not open
    still counts), and `ctx.staff` what each may do. Any of them unknown (no PIN holders, no
    staff list, or proofs `UNCHECKED`): False, the safe side."""
    staff, holders = ctx.staff, ctx.pin_holders
    if staff is None or holders is None or not isinstance(ctx.proof_keys, Mapping):
        return False
    reopeners = {who for who in holders if _reopens(staff.get(who, ()))}
    return reopeners == {closer}


def _self_allowed(close: ShiftClose) -> bool:
    return close.recount_reason is not None and close.authorized_by == close.by


def refuses_self_recount(stored: Shift | None, pushed: Shift, ctx: PushContext) -> bool:
    """TM-2264: the pushed shift brings a close the server does not hold yet that is the
    closer's recount allowed by herself, and she is not alone at the location
    (`alone_at_location`). The whole shift is refused before anything is stored: a manager's
    act that has not happened yet, not a sale. A close the server already holds was judged when
    it arrived, so sending it again (or hiring a second manager later) changes nothing."""
    close = pushed.close
    if close is None or not _self_allowed(close):
        return False
    if stored is not None and seen_close(stored, close):
        return False
    kept = stored.close if stored is not None else None
    closer = close.by if kept is None else kept.by
    return close.by == closer and not alone_at_location(closer, ctx)


def recounted_alone(shift: Shift) -> list[ShiftClose]:
    """TM-2264: the shift's recounts by its closer allowed by herself, by instant: what the corte
    prints as "Recontado sin segundo gerente" and Alertas lists for the owner. The server holds
    one only after it found her alone (`refuses_self_recount`)."""
    if shift.close is None:
        return []
    closer = shift.close.by
    kept = [shift.close] if shift.close.recount_reason is not None else []
    return [c for c in [*kept, *recounts_of(shift)] if c.by == closer and _self_allowed(c)]


def recounts_of(shift: Shift) -> list[ShiftClose]:
    """Every recount the server holds for the shift (the standing one and those in `received`,
    each once), by instant: the closes with a `recount_reason` other than the first count."""
    found: list[ShiftClose] = []
    for value in values_of(shift):
        close = value.close
        if close is None or close.recount_reason is None or same_close(close, shift.close):
            continue
        if not any(same_close(close, seen) for seen in found):
            found.append(close)
    return sorted(found, key=lambda c: (c.at, c.model_dump_json()))


def unapproved_recount(shift: Shift, staff: Mapping[UUID, Collection[Permission]] | None) -> bool:
    """The shift holds a recount by its closer that no one else who may reopen allowed: flagged
    `permission_missing` while the server keeps that value, the record of the attempt (clearing
    the hold does not take it away). Read from the document alone, so any order of arrival ends
    the same."""
    if shift.close is None:
        return False
    closer = shift.close.by
    if shift.close.recount_reason is not None and recount_approval(shift.close, closer, staff) in (
        RecountApproval.missing,
        RecountApproval.not_allowed,
    ):
        # #175 review: a recount the server took as the first close (it arrived before the count
        # it follows: only a modified tablet) is the closer's own: it needs the PIN too.
        return True
    if any(
        value.close is not None
        and value.close.by == closer
        and value.close.recount_reason is None
        and not same_close(value.close, shift.close)
        for value in values_of(shift)
    ):
        # #175 review: two different counts of the closer's own with no reason (a close dated
        # before theirs, only a modified tablet's, becomes the earliest and so the kept one): one
        # of them changed a count they had seen with no manager's PIN. Which one is kept follows
        # "the earliest close", so any order of arrival ends the same; the shift is held either way.
        return True
    return any(
        recount_approval(close, closer, staff)
        in (RecountApproval.missing, RecountApproval.not_allowed)
        for close in recounts_of(shift)
    )


def recount_people(shift: Shift) -> set[UUID]:
    """Who the corte names for the recounts: each one's person and who allowed it."""
    people: set[UUID] = set()
    kept = [shift.close] if shift.close is not None and shift.close.recount_reason else []
    # (a recount taken as the first close is printed too, as the tablet's `recountsOf` does)
    for close in [*kept, *recounts_of(shift)]:
        people.add(close.by)
        if close.authorized_by is not None:
            people.add(close.authorized_by)
    return people
