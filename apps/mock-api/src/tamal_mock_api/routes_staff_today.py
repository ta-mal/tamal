"""#1736 (v0.169.0, proposed, recommended default "caja-con-fondo"): who works today at a location,
for a manager's Caja ("Hoy trabajan: Ana, Beto, Chuy"). As the real API (`staff_today.py` there):
the rule and the list are `tamal_pos_core.staff_today`'s."""

import datetime as dt
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from tamal_contracts import identity as i
from tamal_contracts.common import ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES
from tamal_mock_api.kit import UserAuth, forbidden, not_found, perm, user_bearer
from tamal_mock_api.routes_core import me_of
from tamal_mock_api.state import STATE
from tamal_pos_core.context import business_date
from tamal_pos_core.staff_today import may_see_staff_today, staff_today

router = APIRouter(prefix="/v1", tags=["Staff and devices"], dependencies=[Depends(user_bearer)])


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@router.get(
    "/locations/{id}/staff-today",
    summary="Who works today at a location",
    description='Since v0.169.0 (#1736, proposed, recommended default "caja-con-fondo"): every '
    "person who typed their PIN on a device of the location during its business day (a PIN "
    "session), once, at their first session of the day; the first in first, a tie by name, then "
    "id. A PIN session the server flagged `identity_unverified` counts for nobody. Only someone "
    "who may reopen (`pos.reopen`: an owner, an admin or a manager) is told, in their own "
    "account or in a PIN session on a device of the location (`tamal_pos_core.staff_today`, "
    "vectors `staff_today.json`); anyone else is `403`, before the location is looked at. A "
    "location the caller does not have is `404`. Names people, never money.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.pos_reopen),
)
def get_staff_today(id: UUID, auth: UserAuth, request: Request) -> i.StaffTodayList:
    me = me_of(auth.credentials if auth else "")
    if not may_see_staff_today(me.permissions):
        raise forbidden()
    mine = {loc.id for loc in me.locations}
    if id != demo.LOC or not (me.all_locations or id in mine):
        raise not_found("location")
    here = {d.id for d in DEVICES.devices() if d.location_id == id}
    sessions = [s for s in STATE.pin_sessions.values() if s.device_id in here]
    # #1764: whoever Personal added in the caller's scope too
    people = STATE.roster.people(request.headers.get("x-mock-scope"))
    location = demo.LOCATION
    now = _now()
    zone, cutoff = location.timezone, location.business_day_cutoff
    return i.StaffTodayList(
        location_id=id,
        business_date=business_date(now, zone, cutoff),
        items=staff_today(sessions, people, now=now, timezone=zone, cutoff=cutoff),
    )
