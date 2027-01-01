"""TM-2105 (proposed, recommended default, waiter loop r116): a manager sets today's US dollar rate
from Caja. Like staff-today (`routes_staff_today.py`): someone who may reopen (`pos.reopen`), with
their own account or in a PIN session on a device of the location; anyone else `403` before the
location is looked at."""

import datetime as dt
from uuid import UUID

from fastapi import APIRouter, Depends

from tamal_contracts import pos as p
from tamal_contracts.common import ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_mock_api import demo
from tamal_mock_api.kit import UserAuth, forbidden, not_found, perm, user_bearer
from tamal_mock_api.routes_core import me_of
from tamal_mock_api.state import STATE

router = APIRouter(prefix="/v1", tags=["Staff and devices"], dependencies=[Depends(user_bearer)])

PATH = "/locations/{id}/dollar-rate"
"""The one write outside `/v1/pos/*` a PIN session token may make (`app._pin_sessions_read`)."""


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@router.put(
    PATH,
    summary="Set today's US dollar rate of a location",
    description="Since TM-2105 (proposed): the pesos per US dollar the location takes today "
    '(`DollarRateSet.rate`), or null to turn "Dólares" off for the rest of the business day. '
    "Each call is a new entry of the location's history, never edited, on the server's business "
    "date (the location's zone and cutoff) and clock (`set_at`); the latest of the current "
    "business day is `PosSettings.dollar_rate`, a `settings` change in every device's pull. Only "
    "someone who may reopen (`pos.reopen`: an owner, an admin or a manager) may, with their own "
    "account or in a PIN session (`POST /v1/pos/sessions`): the one write outside `/v1/pos/*` a "
    "PIN session token makes. Anyone else is `403`, before the location is looked at; a location "
    "the caller does not have is `404`.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.pos_reopen),
)
def set_dollar_rate(id: UUID, body: p.DollarRateSet, auth: UserAuth) -> p.DollarRate:
    me = me_of(auth.credentials if auth else "")
    if P.pos_reopen not in me.permissions:
        raise forbidden()
    mine = {loc.id for loc in me.locations}
    if id != demo.LOC or not (me.all_locations or id in mine):
        raise not_found("location")
    who = me.staff_id or me.user.id
    return STATE.set_dollar_rate(body.rate, by=who, now=_now())
