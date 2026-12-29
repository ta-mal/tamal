"""#1927 (v0.263.0, proposed, recommended default "tablets-al-dia"; waiter loop r77): the
location's tablets as the server last heard from them, for a manager closing the day ("¿todo al
día?"). As the real API (`location_tablets.py` there): the rule and the rows are
`tamal_pos_core.tablets`'s."""

import datetime as dt
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from tamal_contracts.common import ErrorResponse
from tamal_contracts.identity import Device
from tamal_contracts.permissions import Permission as P
from tamal_contracts.tablets import CONNECTED_WITHIN, TabletStatusList
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES
from tamal_mock_api.kit import UserAuth, forbidden, not_found, perm, user_bearer
from tamal_mock_api.routes_core import me_of
from tamal_pos_core.tablets import DeviceSeen, may_see_tablets, tablet_status

router = APIRouter(prefix="/v1", tags=["Staff and devices"], dependencies=[Depends(user_bearer)])

DESCRIPTION = (
    'Since v0.263.0 (#1927, proposed, recommended default "tablets-al-dia"): every paired '
    "device of the location (an un-paired one is left out), by name: whether the server heard "
    "from it within `connected_within_seconds` by its own clock, when it last did "
    "(`last_seen_at`, written at most once a minute), and what its latest pull said it had not "
    "sent (`unsent`, the pull's `outbox_count`; null when no pull said it since its pairing or "
    "its last push). `this_device` marks the device of the caller's PIN session. Only someone "
    "who may reopen (`pos.reopen`: an owner, an admin or a manager) is told, in their own "
    "account or in a PIN session on a device of the location (`tamal_pos_core.tablets`); anyone "
    "else is `403`, before the location is looked at. A location the caller does not have is "
    "`404`. Names devices, never tokens, ids, people or money."
)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _in_scope(devices: list[Device], scope: str | None) -> list[Device]:
    """Mock only: a browser test's own tablets (its QRs', or those that called with its scope)."""
    if scope is None:
        return devices
    mine = {d.id for d in DEVICES.devices_in(scope)}
    return [d for d in devices if d.id in mine or DEVICES.device_scopes.get(d.id) == scope]


@router.get(
    "/locations/{id}/tablets",
    summary="How the location's tablets are",
    description=DESCRIPTION,
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.pos_reopen),
)
def get_location_tablets(id: UUID, auth: UserAuth, request: Request) -> TabletStatusList:
    me = me_of(auth.credentials if auth else "")
    if not may_see_tablets(me.permissions):
        raise forbidden()
    mine = {loc.id for loc in me.locations}
    if id != demo.LOC or not (me.all_locations or id in mine):
        raise not_found("location")
    here = [d for d in DEVICES.devices() if d.location_id == id and d.revoked_at is None]
    seen = []
    for d in _in_scope(here, request.headers.get("x-mock-scope")):
        report = DEVICES.outbox.get(d.id)
        seen.append(
            DeviceSeen(
                id=d.id,
                name=d.name,
                paired_at=d.paired_at,
                last_seen_at=d.last_seen_at,
                outbox_count=None if report is None else report[0],
                outbox_reported_at=None if report is None else report[1],
            )
        )
    now = _now()
    return TabletStatusList(
        location_id=id,
        server_time=now,
        connected_within_seconds=int(CONNECTED_WITHIN.total_seconds()),
        items=tablet_status(seen, now=now, caller_device=me.device_id),
    )
