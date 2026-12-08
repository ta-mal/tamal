"""TM-291 round 3 (ERMO, 2026-12-08): the two approvals of the POS sales facts.

- `clear_hold`: a change flagged `permission_missing`, `sync_conflict` or `identity_unverified`
  (or a merge-away of an order that still has live lines or payments) never changes the sales
  facts; they keep the order's last clean version until an owner, admin or manager of its
  location clears the hold. Clearing approves the order as it stands and re-projects it; its
  next flagged change is held again.
- `set_cutover`: a location's cut-over date is its Tamal start. Before it, its SR data counts
  and its POS orders project no facts; from it on, POS counts and no SR batch of those days
  applies. With none, no POS fact counts. Setting, moving or removing it re-projects the days
  it moved.

Each is one transaction: the database checks the person (`app.pos_sales_clear_hold`,
`app.pos_sales_set_cutover`: owner, admin or manager of the location; audit-logged, refusals
too), takes the location's sync lock, and the re-project runs under it before the commit. The
caller is the backend, for a person it authenticated, as with `confirm`'s pending changes.
"""

import datetime as dt
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from mermia_api.pos.sales_reproject import Conn, Reprojection, backend, reproject_in

# TODO: #291 the back office's route for a manager (`/v1/orders?flagged=true` lists the orders;
# a "clear" and a "Tamal start date" action call these); today only the backend calls them.


@dataclass(frozen=True, slots=True)
class Approval:
    code: str
    """`cleared` or `set` (done and re-projected); `unchanged` (the date was already that);
    `not_held` (nothing to clear); `not_found` (no such order or location, or the person is no
    member of the tenant); `forbidden` (not an owner, admin or manager of the location);
    `sr_sales_on_or_after` (SR sales already applied on the new date or later)."""
    reprojection: Reprojection | None
    """What the re-project did, when the approval changed something."""


def clear_hold(conn: Conn, tenant_id: UUID, order_id: UUID, *, user_id: UUID) -> Approval:
    """`user_id` approves the held order as it stands; its facts are then projected."""
    with backend(conn):
        answer = _call(
            conn, "select app.pos_sales_clear_hold(%s, %s, %s)", tenant_id, order_id, user_id
        )
        if answer["code"] != "cleared":
            return Approval(code=str(answer["code"]), reprojection=None)
        done = reproject_in(conn, tenant_id, order_id=order_id)
    return Approval(code="cleared", reprojection=done)


def set_cutover(
    conn: Conn, tenant_id: UUID, location_id: UUID, day: dt.date | None, *, user_id: UUID
) -> Approval:
    """`user_id` sets the location's cut-over date to `day` (None removes it); the days between
    the old date and the new one are re-projected (from the date on, when one side is None)."""
    with backend(conn):
        answer = _call(
            conn,
            "select app.pos_sales_set_cutover(%s, %s, %s, %s)",
            tenant_id,
            location_id,
            day,
            user_id,
        )
        if answer["code"] != "set":
            return Approval(code=str(answer["code"]), reprojection=None)
        before, after = _date(answer["before"]), _date(answer["after"])
        moved = [d for d in (before, after) if d is not None]
        last = None if before is None or after is None else max(moved) - dt.timedelta(days=1)
        done = reproject_in(conn, tenant_id, location_id=location_id, days=(min(moved), last))
    return Approval(code="set", reprojection=done)


def _call(conn: Conn, sql: str, *args: object) -> dict[str, Any]:
    row = conn.execute(sql, args).fetchone()
    assert row is not None and isinstance(row[0], dict)
    return row[0]


def _date(value: object) -> dt.date | None:
    return None if value is None else dt.date.fromisoformat(str(value))
