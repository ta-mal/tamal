"""TM-291 round 3 (ERMO, 2026-12-07): the two approvals of the POS sales facts.

- `clear_hold`: a change flagged `permission_missing`, `sync_conflict` or `identity_unverified`
  never changes the sales facts; they keep the order's last clean version until an owner, admin
  or manager of its location clears the hold. A merge-away of an order that still has live lines
  or payments is held the same way: it keeps its last clean facts (none if it never had any),
  so while held a sale paid before the merge may also count in the order it went into. Clearing
  approves the order as the person reviewed it (its `change_seq`, from the reconcile) and
  re-projects it; its next flagged change is held again. A merged-away order cleared from its
  `held: merged_into` row stays cleared while its money is as the person cleared it (a table
  move or a note keeps it; a dish, quantity, price, discount, void, tip or payment holds it
  again: #317, ERMO 2026-12-10, `app.pos_sales_carry_clear`).
- `set_cutover`: a location's cut-over date is its Tamal start. Before it, its SR data counts
  and its POS orders project no facts; from it on, POS counts and no SR batch of those days
  applies. With none, no POS fact counts. Setting, moving or removing it re-counts the days it
  moved, up to the location's business tomorrow: the date commits first, with its audit row and
  the days left to re-count, and the re-count then runs in short chunks (`cutover_drain`,
  TM-314), so pushes of the location wait about a quarter of a second for it (measured: at
  most 0.26 s). Until it is done the sales readers count none of those days (missing days).
- `acknowledge` (TM-338): a `merged_away` row is informational (the ticket keeps its voids and
  counts no sale); once an owner, admin or manager of the location has seen it, at the order's
  `change_seq`, the reconcile stops listing it until the order changes again. It writes no fact.

`clear_hold` and `acknowledge` are one transaction each: the database checks the person
(`app.pos_sales_clear_hold`, `app.pos_sales_acknowledge_gap`: owner, admin or manager of the
location; audit-logged, refusals too), takes the location's sync lock, and the re-project of the
one order runs under it before the commit. `set_cutover` is one transaction for the date
(`app.pos_sales_set_cutover`, the same checks), then one per chunk of the re-count. The caller is
the backend, for a person it authenticated, as with `confirm`'s pending changes.
"""

import datetime as dt
import logging
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg

from mermia_api.confirm.backfill import failure_reason
from mermia_api.pos import cutover_drain
from mermia_api.pos.cutover_drain import Drained
from mermia_api.pos.reproject_chunk import Chunk
from mermia_api.pos.sales_reproject import Conn, Reprojection, backend, reproject_in

# The back office calls the `_in` variants inside the request's own transaction
# (mermia_api.v1.sales_review, #312), after the rules of `sales_rules`; a date it set is
# re-counted after the commit (`finish_cutover_after`).

log = logging.getLogger(__name__)

CONNECT_TIMEOUT_S = 10


@dataclass(frozen=True, slots=True)
class Approval:
    code: str
    """`cleared` or `set` (done and re-projected); `acknowledged` (done, nothing to re-project);
    `unchanged` (the date was already that); `changed` (the order moved since the person saw it:
    show it again); `update_app` (#472: a clear without `check_lines` of a held merge whose
    lines would go past `merged_into_order_id`, down a chain: only an app on v0.20 or later
    shows where they go); `not_held` (nothing to clear); `not_informational` (only a
    `merged_away` row can be acknowledged); `not_found` (no such order or location, or the
    person is no member of the tenant); `forbidden` (not an owner, admin or manager of the
    location);
    `sr_sales_on_or_after` (SR sales already applied on the new date or later); `held_orders` (a
    day that would go back to SR has a held order: clear or review it first). Since TM-314 no move
    is refused for its size (`too_many_orders` is never answered). Since #393 `set_cutover`'s
    `unchanged` also finishes a re-count a crash left."""
    reprojection: Reprojection | None
    """What the re-project did, when the approval changed something. For `set`, `cut` says the
    re-count did not finish (another holder of the cut-over lock, a failed chunk): the date stands,
    the days left are pending, and `finish_cutover` or the hourly job finishes them."""
    longest_hold_s: float = 0.0
    """`set`: the longest one chunk of the re-count held the location's sync lock."""


def clear_hold(
    conn: Conn,
    tenant_id: UUID,
    order_id: UUID,
    *,
    change_seq: int,
    user_id: UUID,
    lines_go_to: UUID | None = None,
    check_lines: bool = False,
) -> Approval:
    """`user_id` approves the held order as they saw it (`change_seq`, from the reconcile); its
    facts are then projected. A later version answers `changed` and nothing is written. With
    `check_lines` (#457), so does a held merge whose lines would now go elsewhere than
    `lines_go_to` (the row's `lines_go_to_order_id` as the person saw it); without it, one whose
    lines would go past `merged_into_order_id` answers `update_app` (#472)."""
    with backend(conn):
        return clear_hold_in(
            conn,
            tenant_id,
            order_id,
            change_seq=change_seq,
            user_id=user_id,
            lines_go_to=lines_go_to,
            check_lines=check_lines,
        )


def clear_hold_in(
    conn: Conn,
    tenant_id: UUID,
    order_id: UUID,
    *,
    change_seq: int,
    user_id: UUID,
    lines_go_to: UUID | None = None,
    check_lines: bool = False,
) -> Approval:
    """`clear_hold` inside a transaction the caller runs as the backend."""
    answer = _call(
        conn,
        "select app.pos_sales_clear_hold(%s, %s, %s, %s, %s, %s)",
        tenant_id,
        order_id,
        change_seq,
        user_id,
        lines_go_to,
        check_lines,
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
    conn: Conn,
    tenant_id: UUID,
    location_id: UUID,
    day: dt.date | None,
    *,
    user_id: UUID,
    chunk: Chunk | None = None,
) -> Approval:
    """`user_id` sets the location's cut-over date to `day` (None removes it). The date, its
    audit row and the days to re-count (between the old date and the new one, or from the date to
    the location's business tomorrow when one side is None) commit first; then those days are
    re-counted in chunks (`finish_cutover`). `unchanged` (the date was already that) still
    finishes a re-count a crash left (#393), with its `reprojection` when there was one. The
    connection must be idle."""
    with backend(conn):
        answer = set_cutover_in(conn, tenant_id, location_id, day, user_id=user_id)
    if answer.code == "unchanged":
        left = finish_cutover(conn, tenant_id, location_id, chunk=chunk)
        if left.orders == 0 and left.outcome == "done":  # nothing was pending
            return answer
        # #400: `busy` re-counted nothing; with no pending row there was nothing to re-count
        if (
            left.orders == 0
            and left.outcome == "busy"
            and not _has_pending(conn, tenant_id, location_id)
        ):
            return answer
        return _approved(left, "unchanged")
    if answer.code != "set":
        return answer
    return _approved(finish_cutover(conn, tenant_id, location_id, chunk=chunk))


def set_cutover_in(
    conn: Conn, tenant_id: UUID, location_id: UUID, day: dt.date | None, *, user_id: UUID
) -> Approval:
    """The date change alone, inside a transaction the caller runs as the backend: its checks,
    the date, its audit row and the days left to re-count, nothing re-counted
    (`reprojection` None). After the caller commits, `finish_cutover` re-counts them (or the
    hourly job does, within the hour); until then those days are `cut-over pending`."""
    answer = _call(
        conn,
        "select app.pos_sales_set_cutover(%s, %s, %s, %s)",
        tenant_id,
        location_id,
        day,
        user_id,
    )
    return Approval(code=str(answer["code"]), reprojection=None)


def finish_cutover(
    conn: Conn, tenant_id: UUID, location_id: UUID, *, chunk: Chunk | None = None
) -> Drained:
    """Re-counts the location's days left by a move of its date, in chunks of one transaction
    each (`cutover_drain.drain`). The connection must be idle. Safe to call any time: with
    nothing pending it does nothing."""
    return cutover_drain.drain(conn, tenant_id, location_id, chunk=chunk)


def finish_cutover_after(url: str, tenant_id: UUID, location_id: UUID) -> Drained | None:
    """`finish_cutover` once the request that wrote the date has committed (#312: the start
    date route and an `autostart` pairing run it as a background task), on a connection of its
    own. Never raises: the date already stands, and the hourly job carries on whatever is left
    (at most 40 chunks a location per run).
    None when it could not connect (logged with the error's class only)."""
    try:
        with psycopg.connect(url, connect_timeout=CONNECT_TIMEOUT_S) as conn:
            return finish_cutover(conn, tenant_id, location_id)
    except Exception as error:  # a background task: nobody is left to answer
        log.log(
            logging.WARNING if isinstance(error, psycopg.Error) else logging.ERROR,
            "pos sales re-count after a start date move: tenant %s, location %s did not run: %s",
            tenant_id, location_id, failure_reason(error),
        )  # fmt: skip
        return None


def _has_pending(conn: Conn, tenant_id: UUID, location_id: UUID) -> bool:
    """A re-count is left for the location (no lock)."""
    return location_id in cutover_drain.pending_locations(conn, tenant_id)


def _approved(drained: Drained, code: str = "set") -> Approval:
    done = Reprojection(orders=drained.orders, held=drained.held, cut=drained.outcome != "done")
    return Approval(code=code, reprojection=done, longest_hold_s=drained.longest_hold_s)


def _call(conn: Conn, sql: str, *args: object) -> dict[str, Any]:
    row = conn.execute(sql, args).fetchone()
    assert row is not None and isinstance(row[0], dict)
    return row[0]
