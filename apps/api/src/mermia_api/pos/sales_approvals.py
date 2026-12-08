"""TM-291 round 3 (ERMO, 2026-12-07): the two approvals of the POS sales facts.

- `clear_hold`: a change flagged `permission_missing`, `sync_conflict` or `identity_unverified`
  never changes the sales facts; they keep the order's last clean version until an owner, admin
  or manager of its location clears the hold. A merge-away of an order that still has live lines
  or payments is held the same way: it keeps its last clean facts (none if it never had any),
  so while held a sale paid before the merge may also count in the order it went into. Clearing
  approves the order as the person reviewed it (its `change_seq`, from the reconcile) and
  re-projects it; its next flagged change is held again.
- `set_cutover`: a location's cut-over date is its Tamal start. Before it, its SR data counts
  and its POS orders project no facts; from it on, POS counts and no SR batch of those days
  applies. With none, no POS fact counts. Setting, moving or removing it re-projects the days
  it moved, up to the location's business tomorrow.
- `acknowledge` (TM-338): a `merged_away` row is informational (the ticket keeps its voids and
  counts no sale); once an owner, admin or manager of the location has seen it, at the order's
  `change_seq`, the reconcile stops listing it until the order changes again. It writes no fact.

Each is one transaction: the database checks the person (`app.pos_sales_clear_hold`,
`app.pos_sales_set_cutover`, `app.pos_sales_acknowledge_gap`: owner, admin or manager of the
location; audit-logged, refusals too), takes the location's sync lock, and the re-project runs
under it before the commit. The caller is the backend, for a person it authenticated, as with
`confirm`'s pending changes.
"""

import datetime as dt
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from mermia_api.pos.sales_reproject import Conn, Reprojection, backend, reproject_in

# The back office calls the `_in` variants inside the request's own transaction
# (mermia_api.v1.sales_review, #312), after the rules of `sales_rules`.

MAX_REPROJECT_ORDERS = 2000
"""A date change whose re-project would read more orders than this is refused
(`too_many_orders`): the re-project runs in one transaction under the location's sync lock, so
its pushes wait for all of it. At a few milliseconds an order, 2,000 keeps that wait to seconds.
"""
# TODO: #314 re-project a long date change in day batches after the commit, then drop the cap.


@dataclass(frozen=True, slots=True)
class Approval:
    code: str
    """`cleared` or `set` (done and re-projected); `acknowledged` (done, nothing to re-project);
    `unchanged` (the date was already that); `changed` (the order moved since the person saw it:
    show it again); `not_held` (nothing to clear); `not_informational` (only a `merged_away` row
    can be acknowledged); `not_found` (no such order or location, or the person is no member of
    the tenant); `forbidden` (not an owner, admin or manager of the location);
    `sr_sales_on_or_after` (SR sales already applied on the new date or later); `held_orders` (a
    day that would go back to SR has a held order: clear or review it first); `too_many_orders`
    (the re-project would read more than `MAX_REPROJECT_ORDERS` orders)."""
    reprojection: Reprojection | None
    """What the re-project did, when the approval changed something."""


def clear_hold(
    conn: Conn, tenant_id: UUID, order_id: UUID, *, change_seq: int, user_id: UUID
) -> Approval:
    """`user_id` approves the held order as they saw it (`change_seq`, from the reconcile); its
    facts are then projected. A later version answers `changed` and nothing is written."""
    with backend(conn):
        return clear_hold_in(conn, tenant_id, order_id, change_seq=change_seq, user_id=user_id)


def clear_hold_in(
    conn: Conn, tenant_id: UUID, order_id: UUID, *, change_seq: int, user_id: UUID
) -> Approval:
    """`clear_hold` inside a transaction the caller runs as the backend."""
    answer = _call(
        conn,
        "select app.pos_sales_clear_hold(%s, %s, %s, %s)",
        tenant_id,
        order_id,
        change_seq,
        user_id,
    )
    if answer["code"] != "cleared":
        return Approval(code=str(answer["code"]), reprojection=None)
    done = reproject_in(conn, tenant_id, order_id=order_id)
    return Approval(code="cleared", reprojection=done)


def acknowledge(
    conn: Conn, tenant_id: UUID, order_id: UUID, *, change_seq: int, user_id: UUID
) -> Approval:
    """`user_id` has seen the order's `merged_away` row (TM-338) as the reconcile listed it
    (`change_seq`): `gaps` stops listing it until the order changes again. No fact is written,
    so nothing is re-projected. Only `merged_away` rows (`not_informational` otherwise)."""
    with backend(conn):
        return acknowledge_in(conn, tenant_id, order_id, change_seq=change_seq, user_id=user_id)


def acknowledge_in(
    conn: Conn, tenant_id: UUID, order_id: UUID, *, change_seq: int, user_id: UUID
) -> Approval:
    """`acknowledge` inside a transaction the caller runs as the backend."""
    answer = _call(
        conn,
        "select app.pos_sales_acknowledge_gap(%s, %s, %s, %s)",
        tenant_id,
        order_id,
        change_seq,
        user_id,
    )
    return Approval(code=str(answer["code"]), reprojection=None)


def set_cutover(
    conn: Conn, tenant_id: UUID, location_id: UUID, day: dt.date | None, *, user_id: UUID
) -> Approval:
    """`user_id` sets the location's cut-over date to `day` (None removes it); the days the
    database names (between the old date and the new one, or from the date to the location's
    business tomorrow when one side is None) are re-projected."""
    with backend(conn):
        return set_cutover_in(conn, tenant_id, location_id, day, user_id=user_id)


def set_cutover_in(
    conn: Conn, tenant_id: UUID, location_id: UUID, day: dt.date | None, *, user_id: UUID
) -> Approval:
    """`set_cutover` inside a transaction the caller runs as the backend."""
    answer = _call(
        conn,
        "select app.pos_sales_set_cutover(%s, %s, %s, %s, %s)",
        tenant_id,
        location_id,
        day,
        user_id,
        MAX_REPROJECT_ORDERS,
    )
    if answer["code"] != "set":
        return Approval(code=str(answer["code"]), reprojection=None)
    days = (_date(answer["from"]), _date(answer["to"]))
    done = reproject_in(conn, tenant_id, location_id=location_id, days=days)
    return Approval(code="set", reprojection=done)


def _call(conn: Conn, sql: str, *args: object) -> dict[str, Any]:
    row = conn.execute(sql, args).fetchone()
    assert row is not None and isinstance(row[0], dict)
    return row[0]


def _date(value: object) -> dt.date | None:
    return None if value is None else dt.date.fromisoformat(str(value))
