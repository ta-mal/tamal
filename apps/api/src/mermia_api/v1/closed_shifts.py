"""#2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): the closed shifts
of the last days, so a corte can be read again and reprinted from Caja ("Cortes anteriores").

- `GET /v1/closed-shifts`: the closed (counted) shifts of the caller's locations, filtered by
  location and business date, in pages of at most 20 by id; each row (`ClosedShift`) carries its
  corte's expected, counted and difference, the server's own.
- `GET /v1/closed-shifts/{id}`: the report of one of them, the same `ShiftReport` as
  `GET /v1/shifts/{id}`.

Both need `pos.shift` (`tamal_pos_core.past_cortes`): a caller who also holds `reports.read` (an
owner, an admin or a manager) reads every closed shift of their locations; a cashier only the
shifts she opened (`opened_by`: a PIN session's staff member, or an account's linked staff row).
An open shift is never listed or read here: its drawer stays `pos.reopen`'s (the blind count,
`GET /v1/shifts/{id}`). The caller's locations are read as the person (row-level security decides,
as `GET /v1/me` lists them), then the documents as the backend, filtered by them and by the rule:
another location, or a shift that is not the caller's, answers `404`. Nothing here writes.
"""

import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from mermia_api.pos import order_reads
from mermia_api.pos.order_reads import ShiftFilter
from mermia_api.pos.sales_rules import MINE
from tamal_contracts import pos as p
from tamal_contracts.common import ErrorResponse, Page
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Permission as P
from tamal_pos_core.past_cortes import (
    READS_OWN_CORTES,
    may_read_past_corte,
    reads_every_corte,
)

from .core import perm
from .errors import not_found
from .orders_shifts import _backend
from .pages import CursorParam, after, page
from .session import Session, UserSession

RowLimit = Annotated[int, Query(ge=1, le=20)]
"""Each row carries its corte's figures, worked out per shift: at most 20 to a page."""

router = APIRouter(
    tags=["Orders and shifts"],
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
)


def _locations(s: Session, location_id: UUID | None) -> list[UUID]:
    """The caller's locations, read as the person (row-level security decides), narrowed to
    `location_id` when it is one of them; any other answers `404`."""
    s.require(READS_OWN_CORTES)
    mine = [r[0] for r in s.conn.execute("select id from public.location order by id").fetchall()]
    if location_id is None:
        return mine
    if location_id not in mine:
        raise not_found("location")
    return [location_id]


def _own_staff(s: Session) -> tuple[UUID, ...]:
    """The caller's own POS staff rows: a PIN session's person, or the staff row an account is
    linked to (`staff.user_id`). Read as the backend, inside `_backend`."""
    if s.caller.session is SessionKind.pin:
        return () if s.caller.staff_id is None else (s.caller.staff_id,)
    rows = s.conn.execute(MINE, {"tenant": s.caller.tenant_id, "user": s.caller.user_id})
    return tuple(r[0] for r in rows.fetchall())


@router.get(
    "/closed-shifts",
    summary="List closed cash shifts to read a corte again",
    **perm(P.pos_shift),
)
def list_closed_shifts(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    limit: RowLimit = 20,
    cursor: CursorParam = None,
) -> Page[p.ClosedShift]:
    locations = _locations(s, location_id)
    every = reads_every_corte(s.caller.permissions)
    with _backend(s):
        own = None if every else _own_staff(s)
        where = ShiftFilter(
            start=start, end=end, status=p.ShiftStatus.closed, counted_only=True, opened_by=own
        )
        shifts = order_reads.shift_rows(
            s.conn, s.caller.tenant_id, locations, where, after(cursor), limit + 1
        )
        # The query already holds the rule; the shared one is checked again on what it returns.
        kept = [x for x in shifts if may_read_past_corte(s.caller.permissions, own or (), x)]
        shown = page(kept, limit, lambda x: x.id)
        # Each row's figures are its corte's, worked out as `GET /v1/closed-shifts/{id}` does.
        reports = [
            order_reads.read_shift_report(s.conn, s.caller.tenant_id, x.id, locations)
            for x in shown.items
        ]
    rows = [p.ClosedShift.of(r) for r in reports if r is not None]
    return Page[p.ClosedShift](items=rows, next_cursor=shown.next_cursor)


@router.get("/closed-shifts/{id}", summary="Read a closed shift's corte", **perm(P.pos_shift))
def get_closed_shift(id: UUID, s: UserSession) -> p.ShiftReport:
    """The same numbers `GET /v1/shifts/{id}` answers, for a closed shift the caller may read."""
    locations = _locations(s, None)
    with _backend(s):
        own = _own_staff(s)
        report = order_reads.read_shift_report(s.conn, s.caller.tenant_id, id, locations)
    if report is None or not may_read_past_corte(s.caller.permissions, own, report.shift):
        raise not_found("shift")
    return report
