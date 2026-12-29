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
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE, business_date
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


@router.get(
    "/locations/{id}/device-clocks",
    summary="Tablets with a wrong clock",
    description="TM-2153: the location's paired (not un-paired) tablets whose latest push was "
    "sent more than the clock skew tolerance (5 minutes) from the server's clock, by name, then "
    "id. A tablet leaves the list when it pushes again with a right clock. `staff_id` is the "
    "person of its latest PIN session the server holds, null when it holds none. A caller "
    "without `alerts.read` is `403`; a location the caller does not have is `404`.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.alerts_read),
)
def list_device_clocks(id: UUID, auth: UserAuth) -> list[i.DeviceClock]:
    me = me_of(auth.credentials if auth else "")
    if P.alerts_read not in me.permissions:
        raise forbidden()
    if id != demo.LOC or not (me.all_locations or id in {loc.id for loc in me.locations}):
        raise not_found("location")
    rows: list[i.DeviceClock] = []
    names = STATE.roster.names()  # a person given up keeps their name
    for device in DEVICES.devices():
        held = STATE.clocks.get(device.id)
        if device.location_id != id or device.revoked_at is not None or held is None:
            continue
        ahead, seen_at = held
        if abs(ahead) <= DEFAULT_CLOCK_SKEW_TOLERANCE:
            continue
        rows.append(
            i.DeviceClock(
                device_id=device.id,
                device_name=device.name,
                staff_id=(who := STATE.latest_pin_staff.get(device.id)),
                staff_name=None if who is None else names.get(who),
                # a hostile `sent_at` (year 9999) is held at the edge, never a 500
                ahead_ms=max(
                    -i.MAX_CLOCK_AHEAD_MS,
                    min(i.MAX_CLOCK_AHEAD_MS, ahead // dt.timedelta(milliseconds=1)),
                ),
                seen_at=seen_at,
            )
        )
    return sorted(rows, key=lambda row: (row.device_name, row.device_id))
