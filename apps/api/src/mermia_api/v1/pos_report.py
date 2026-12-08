"""TM-176: `GET /v1/pos/shifts/{id}/report`, a tablet reads the server's shift report
(docs/tamal/03-api-contract.md section 5.5): the same `ShiftReport` as `GET /v1/shifts/{id}`, for
a shift of the device's own location. It is what a cashier prints at the end of a shift when there
is a network.

The tenant and the location are the device's (its token); a shift of any other location, or one
the server does not have, answers `404`, as another tenant's would. Read in one read-only
transaction as `service_role` (`order_reads.read_shift_report`). Like the push, it never answers
`426`: an outdated app may still print the count of its drawer. Each tablet has its own limit
(`pos_limits.REPORT`).
"""

import logging
from uuid import UUID

import psycopg
from fastapi import APIRouter

from mermia_api.pos import order_reads
from tamal_contracts.common import ErrorResponse
from tamal_contracts.pos import ShiftReport

from .errors import not_found, unavailable
from .pos_device import BACKEND_ROLE, PosConnection
from .pos_limits import ReportDevice

log = logging.getLogger(__name__)

STATEMENT_TIMEOUT = "10s"
RETRY_AFTER = 5

router = APIRouter(
    prefix="/pos",
    tags=["POS sync"],
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not this location's shift."},
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)


@router.get(
    "/shifts/{id}/report",
    summary="Read a shift report from a device",
    description="The same report as `GET /v1/shifts/{id}`, for a shift of the device's "
    "location: the server's count to print at the end of a shift.",
)
def get_pos_shift_report(id: UUID, device: ReportDevice, conn: PosConnection) -> ShiftReport:
    try:
        with conn.transaction():
            conn.execute("set transaction read only")
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            report = order_reads.read_shift_report(conn, device.tenant_id, id, [device.location_id])
    except psycopg.errors.QueryCanceled:
        log.warning("pos: shift report %s ran past %s, answered 503", id, STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    if report is None:
        raise not_found("shift")
    return report
