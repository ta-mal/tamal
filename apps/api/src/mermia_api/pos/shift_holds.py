"""#293 round 2: a person clears a held cash shift (contract 03 v0.8, section 5.9).

A shift is held (`sync_conflict`) when a device sent an opening or a close the server had not
seen and that differs from the kept one (`tamal_pos_core.shift_values`). Every value is in
`Shift.received`, with who pushed it and when. Clearing it is a decision, not an approval of
what is there: the person says which float and which count stand (one a device sent, or another
with a reason), as they saw the shift (`change_seq`). The database checks the person and the
location as for a held sale (`app.pos_shift_clear_conflict`, which calls
`app.pos_sales_approver`; refusals audited), takes the location's sync lock, stores the
resolution, removes the flag and writes an audit row with both sides. No sales fact changes: a
shift is the drawer, not a sale, so nothing is re-projected.
"""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from mermia_api.pos.sales_reproject import Conn, backend
from tamal_contracts.sales_review import ShiftDecision
from tamal_pos_core.references import redact_note


@dataclass(frozen=True, slots=True)
class ShiftClearance:
    code: str
    """`cleared`; `changed` (the shift moved since the person saw it: show it again);
    `not_held`; `not_found` (no such shift, or the person is no member of the tenant);
    `forbidden` (not an owner, admin or manager of its location); `invalid` (a count for an open
    shift or none for a closed one); `reason_needed` (an amount no device sent and that does not
    stand, with no reason; since #368 the standing resolution's values need none).
    The route answers them as for a held sale: `409 version_conflict`, `409 not_held`, `404`,
    `403 role_not_allowed`, and `422 validation_error` for the last two."""
    change_seq: int | None = None
    """The shift's version after a clearance, or the one it has now (`changed`)."""


def clear_conflict_in(
    conn: Conn, tenant_id: UUID, shift_id: UUID, *, change_seq: int, user_id: UUID,
    decision: ShiftDecision,
) -> ShiftClearance:  # fmt: skip
    """Inside the caller's transaction, as the backend (the route's `_backend`):
    `POST /v1/sales/review/{id}/clear` with `shift` (`mermia_api.v1.sales_review_shifts`)."""
    row = conn.execute(
        "select app.pos_shift_clear_conflict(%s, %s, %s, %s, %s, %s, %s)",
        (
            tenant_id,
            shift_id,
            change_seq,
            user_id,
            decision.opening_float,
            decision.counted_cash,
            # #912: what a person types is kept without a card number or CLABE, in the shift
            # and in the audit row both (the database copies this one).
            None if decision.reason is None else redact_note(decision.reason),
        ),
    ).fetchone()
    assert row is not None and isinstance(row[0], dict)
    answer: dict[str, Any] = row[0]
    seq = answer.get("change_seq")
    return ShiftClearance(code=str(answer["code"]), change_seq=None if seq is None else int(seq))


def clear_conflict(
    conn: Conn, tenant_id: UUID, shift_id: UUID, *, change_seq: int, user_id: UUID,
    decision: ShiftDecision,
) -> ShiftClearance:  # fmt: skip
    """`clear_conflict_in` in a transaction of its own, as the backend."""
    with backend(conn):
        return clear_conflict_in(
            conn, tenant_id, shift_id, change_seq=change_seq, user_id=user_id, decision=decision
        )
