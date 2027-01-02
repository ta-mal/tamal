"""#349 with #293 (contract v0.8, section 5.9): held cash shifts on the held list and in `clear`.

A shift held by `sync_conflict`, or flagged `totals_mismatch` (v0.35, #732), is a
`ShiftReviewItem`, listed with the orders by business date then
id. As for orders, every query runs as the backend inside the request's transaction and takes the
caller's locations (`scope`, read as the person under row-level security). The clearance itself is
`mermia_api.pos.shift_holds.clear_conflict_in` (`app.pos_shift_clear_conflict`); who may is
`mermia_api.pos.sales_rules`, as for a held sale. The Spanish lines are the mock's.
"""

import datetime as dt
import logging
from uuid import UUID

from pydantic import ValidationError

from mermia_api.pos import sales_rules, shift_holds
from mermia_api.pos.sales_reproject import Conn
from tamal_contracts import pos as p
from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode
from tamal_pos_core import standing_count, standing_float, values_of

from .errors import ApiError, not_found
from .sales_review_data import FIRST, Refused, Who, rule_refusal

log = logging.getLogger(__name__)

_ROWS = """
select s.business_date, s.id, s.change_seq, app.pos_shift_document(s.tenant_id, s.id)::text
from public.pos_shift s
where s.tenant_id = %(tenant)s and s.flags && array['sync_conflict', 'totals_mismatch']
  and s.location_id = any(%(scope)s)
  and (%(location)s::uuid is null or s.location_id = %(location)s::uuid)
  and (%(start)s::date is null or s.business_date >= %(start)s::date)
  and (%(end)s::date is null or s.business_date <= %(end)s::date)
  and not (%(counted_only)s and s.status = 'open')
  and (s.business_date, s.id) > (%(after_day)s, %(after_id)s)
order by s.business_date, s.id
limit %(limit)s
"""

CHANGED_ES = "Esta caja cambió desde que la viste. Revísala otra vez."
NOT_HELD_ES = "Esta caja ya no está en revisión. Actualiza la lista."
SHIFT_NEEDED_ES = "Elige el fondo y el corte que valen."
NOT_A_SHIFT_ES = "Esta venta no es una caja."
COUNT_NEEDED_ES = "Escribe el corte que vale."
NO_COUNT_ES = "Esta caja sigue abierta: todavía no lleva corte."
REASON_NEEDED_ES = "Ningún dispositivo mandó ese monto. Escribe por qué es el correcto."


def rows(
    conn: Conn,
    who: Who,
    scope: list[UUID],
    *,
    location: UUID | None = None,
    start: dt.date | None = None,
    end: dt.date | None = None,
    after: tuple[dt.date, UUID] = FIRST,
    limit: int = 1000,
    counted_only: bool = False,
) -> list[s.ShiftReviewItem]:
    """The held shifts of the caller's locations, by business date then shift id: the first
    `limit` the contract can read. One it can't (a later contract tightening, a backfill) is left
    off and logged at ERROR with its ids only; the read goes on past it, so a page of such rows
    never ends the list early. `ShiftReviewItem` needs the shift's own fields, so a row can't be
    listed degraded. Support clears it by hand. `counted_only` (#1743, the blind count): a shift
    still open is left out, since its floats are only for someone who may reopen."""
    args = {"tenant": who.tenant_id, "scope": scope, "location": location, "start": start}
    args |= {"end": end, "limit": limit, "counted_only": counted_only}
    shifts: list[tuple[int, p.Shift]] = []
    while True:
        found = conn.execute(_ROWS, args | {"after_day": after[0], "after_id": after[1]}).fetchall()
        for day, shift_id, seq, doc in found:
            after = (day, shift_id)
            try:
                shifts.append((int(seq), p.Shift.model_validate_json(doc)))
            except ValidationError:
                log.error(
                    "sales review: held shift %s of tenant %s is outside the contract: left off "
                    "the list", shift_id, who.tenant_id,
                )  # fmt: skip
        if len(found) < limit or len(shifts) >= limit:
            break
    shifts = shifts[:limit]
    own = (
        sales_rules.own_shift_holds(conn, who.tenant_id, who.user_id, [x.id for _, x in shifts])
        if sales_rules.needs_own_check(who.role)
        else {}
    )
    return [_item(shift, seq, who, own.get(shift.id)) for seq, shift in shifts]


def _item(shift: p.Shift, seq: int, who: Who, own: sales_rules.Refusal | None) -> s.ShiftReviewItem:
    refusal = sales_rules.act_refusal(who.role, pin=who.pin, action=s.ReviewAction.clear, own=own)
    conflict = p.SyncFlag.sync_conflict in shift.flags  # the first cause, as for an order
    return s.ShiftReviewItem(
        held_because=s.HoldCause.sync_conflict if conflict else s.HoldCause.totals_mismatch,
        shift_id=shift.id,
        location_id=shift.location_id,
        business_date=shift.business_date,
        status=shift.status,
        opening_float=standing_float(shift),
        counted_cash=standing_count(shift),
        received=values_of(shift),  # the standing recount included (v0.8.1)
        change_seq=seq,
        can_act=refusal is None,
        cannot_act_es=None if refusal is None else refusal.message_es,
        why_es=s.WHY_SHIFT_ES if conflict else s.WHY_SHIFT_RECOUNT_ES,
    )


def clear(
    conn: Conn, who: Who, shift_id: UUID, location: UUID, body: s.SalesReviewDecision
) -> s.SalesReviewResult:
    """The person's decision of the float and count that stand. Inside the request's
    transaction, as the backend, through the same `writes.idempotent` as an order's clearance;
    `location` is the shift's, in the caller's scope. The refusals in the mock's order: the role
    (`403`), no `shift` (`422`), then the database's (`changed`, `not_held`, `invalid`,
    `reason_needed`)."""

    def refuse(r: sales_rules.Refusal) -> Refused:
        after = {"reason": r.reason}
        return Refused(
            rule_refusal(r), ("pos_shift.conflict_refused", "pos_shift", shift_id, after)
        )

    first = sales_rules.act_refusal(who.role, pin=who.pin, action=s.ReviewAction.clear)
    if first is not None:
        raise refuse(first)
    decision = body.shift
    if decision is None:
        raise shift_needed()
    # TODO: #2268 picking a corrected float (a correction's, not the opening's) should ask a reason

    if sales_rules.needs_own_check(who.role):
        # The clearance's own lock, taken first, as for an order: no push changes the hold or
        # who took part between this check and the clearance (busy: 503).
        conn.execute("select app.lock_sync(%s, %s)", (who.tenant_id, location))
        if held_at(conn, who.tenant_id, shift_id, body.change_seq):
            own = sales_rules.own_shift_holds(conn, who.tenant_id, who.user_id, [shift_id])
            if shift_id in own:
                raise refuse(own[shift_id])
    done = shift_holds.clear_conflict_in(
        conn, who.tenant_id, shift_id, change_seq=body.change_seq, user_id=who.user_id,
        decision=decision,
    )  # fmt: skip
    if done.code == "forbidden":  # the database wrote its own audit row: answer with a commit
        raise Refused(rule_refusal(sales_rules.ROLE_NOT_ALLOWED), None)
    raise_for(done.code, counted=decision.counted_cash is not None)
    return s.SalesReviewResult(order_id=shift_id, outcome=s.ReviewOutcome.cleared)


def location_of(conn: Conn, tenant_id: UUID, shift_id: UUID) -> UUID | None:
    row = conn.execute(
        "select location_id from public.pos_shift where tenant_id = %s and id = %s",
        (tenant_id, shift_id),
    ).fetchone()
    return None if row is None else row[0]


def held_at(conn: Conn, tenant_id: UUID, shift_id: UUID, change_seq: int) -> bool:
    """The shift is at `change_seq` and held: what a clearance would decide."""
    row = conn.execute(
        """select 1 from public.pos_shift where tenant_id = %s and id = %s and change_seq = %s
             and flags && array['sync_conflict', 'totals_mismatch']""",
        (tenant_id, shift_id, change_seq),
    ).fetchone()
    return row is not None


def _invalid(message: str, es: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, es)


def shift_needed() -> ApiError:
    """A shift's id with no `shift` in the body."""
    return _invalid("a shift is cleared with `shift`", SHIFT_NEEDED_ES)


def not_a_shift() -> ApiError:
    """`shift` in the body of an order's clear or acknowledge."""
    return _invalid("`shift` is only for a shift", NOT_A_SHIFT_ES)


def raise_for(code: str, *, counted: bool) -> None:
    """The database's answer to a shift's clearance, when it did not clear it (`forbidden` is
    the route's: it is answered with a commit, so its audit row stays). `counted`: the decision
    had a count (an `invalid` one then was for an open shift)."""
    if code == "cleared":
        return
    if code == "not_found":  # as an unknown order's: an id of another location says nothing
        raise not_found("order")
    if code == "changed":
        raise ApiError(
            409, ErrorCode.version_conflict, "the shift changed since it was listed", CHANGED_ES
        )
    if code == "not_held":
        raise ApiError(409, ErrorCode.not_held, "the shift is not held", NOT_HELD_ES)
    if code == "invalid":
        if counted:
            raise _invalid("an open shift takes no `counted_cash`", NO_COUNT_ES)
        raise _invalid("a closed shift needs `counted_cash`", COUNT_NEEDED_ES)
    if code == "reason_needed":  # neither a device sent it nor does it stand (#368)
        raise _invalid("an amount no device sent and that does not stand needs `reason`",
                       REASON_NEEDED_ES)  # fmt: skip
    raise RuntimeError(f"unexpected answer from the database: {code}")
