"""#2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): the closed shifts
of the last days, so a corte can be read again and reprinted from Caja ("Cortes anteriores").

Whoever holds `pos.shift` may ask (`tamal_pos_core.past_cortes`): someone who reads reports gets
every closed shift of their locations, a cashier only the shifts she opened. An open shift is
never listed or read here; another location, or a shift that is not the caller's, answers `404`.
"""

import datetime as dt
from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.permissions import pin_session_permissions
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES
from tamal_mock_api.kit import (
    CursorParam,
    UserAuth,
    forbidden,
    not_found,
    page,
    perm,
    user_bearer,
)
from tamal_mock_api.sales_review_rules import account
from tamal_mock_api.state import STATE
from tamal_pos_core.past_cortes import may_read_past_corte, reads_past_cortes

router = APIRouter(prefix="/v1", tags=["Orders and shifts"], dependencies=[Depends(user_bearer)])

RowLimit = Annotated[int, Query(ge=1, le=50)]
"""Each row carries its corte's figures, worked out per shift: at most 50 to a page."""

_LIST_DESCRIPTION = (
    'Since #2000 (proposed, "cortes-anteriores"): the closed (counted) shifts of the caller\'s '
    "locations, to read a corte again and reprint it. A caller who also holds `reports.read` gets "
    "every one; anyone else (a cashier) only the shifts they opened (`opened_by`, the corte's "
    "cajero; an account through its linked staff row). An open shift is never listed here. Each "
    "row (`ClosedShift`) carries the corte's expected, counted and difference as "
    "`GET /v1/closed-shifts/{id}` answers them. Filter by location and business date; a page of "
    "at most 50 at a time, by id."
)
_READ_DESCRIPTION = (
    'Since #2000 (proposed, "cortes-anteriores"): the report of a closed shift, the same one '
    "`GET /v1/shifts/{id}` answers, by the list's rule: an open shift, another location's or "
    "(for a caller without `reports.read`) a shift someone else opened answers `404`."
)


@dataclass(frozen=True, slots=True)
class _Reader:
    held: tuple[P, ...]
    staff: frozenset[UUID]
    locations: frozenset[UUID] | None
    """None: every location of the tenant."""


def _reader(auth: UserAuth) -> _Reader:
    token = auth.credentials if auth else ""
    me = DEVICES.me(token)
    if me is not None:
        reader = _Reader(
            held=tuple(pin_session_permissions(me.role)),
            staff=frozenset() if me.staff_id is None else frozenset({me.staff_id}),
            locations=frozenset(loc.id for loc in me.locations),
        )
    else:
        caller = account(token)
        known = demo.me(caller.role)
        reader = _Reader(
            held=tuple(known.permissions),
            staff=caller.staff,
            locations=None if known.all_locations else frozenset(loc.id for loc in known.locations),
        )
    if not reads_past_cortes(reader.held):
        raise forbidden()
    return reader


Reader = Annotated[_Reader, Depends(_reader)]


def _here(reader: _Reader, location: UUID) -> bool:
    return reader.locations is None or location in reader.locations


@router.get(
    "/closed-shifts",
    summary="List closed cash shifts to read a corte again",
    description=_LIST_DESCRIPTION,
    **perm(P.pos_shift),
)
def list_closed_shifts(
    reader: Reader,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    limit: RowLimit = 50,
    cursor: CursorParam = None,
) -> Page[p.ClosedShift]:
    if location_id is not None and not _here(reader, location_id):
        raise not_found("location")
    shifts = sorted(
        (
            s
            for _, s in STATE.shifts.values()
            if _here(reader, s.location_id)
            and (location_id is None or s.location_id == location_id)
            and (start is None or s.business_date >= start)
            and (end is None or s.business_date <= end)
            and may_read_past_corte(reader.held, reader.staff, s)
        ),
        key=lambda s: s.id,
    )
    shown = page(shifts, limit, cursor)
    rows = [p.ClosedShift.of(STATE.shift_report(s.id)) for s in shown.items]
    return Page[p.ClosedShift](items=rows, next_cursor=shown.next_cursor)


@router.get(
    "/closed-shifts/{id}",
    summary="Read a closed shift's corte",
    description=_READ_DESCRIPTION,
    **perm(P.pos_shift),
)
def get_closed_shift(id: UUID, reader: Reader) -> p.ShiftReport:
    held = STATE.shifts.get(id)
    if held is None:
        raise not_found("shift")
    shift = held[1]
    if not _here(reader, shift.location_id) or not may_read_past_corte(
        reader.held, reader.staff, shift
    ):
        raise not_found("shift")
    return STATE.shift_report(id)
