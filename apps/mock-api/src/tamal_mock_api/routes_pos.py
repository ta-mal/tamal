"""The POS device's three calls, and the back office's read-only view of what was sold."""

import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.sync import PosSnapshot, PullResponse, PushRequest, PushResponse
from tamal_mock_api import demo
from tamal_mock_api.kit import CursorParam, Limit, device_bearer, not_found, page, perm, user_bearer
from tamal_mock_api.state import STATE

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])
office = APIRouter(prefix="/v1", tags=["Orders and shifts"], dependencies=[Depends(user_bearer)])


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@device.get("/snapshot", summary="Everything a device needs to sell at one location")
def get_pos_snapshot(location_id: Annotated[UUID, Query()]) -> PosSnapshot:
    """Call it once after pairing, and again whenever a pull answers `reset_required`.
    Then keep up to date with the pull, starting from `cursor`. A device that starts in the
    middle of a shift gets what the open shifts are made of: their cash movements and the
    orders already paid in them."""
    snap = demo.snapshot()
    return snap.model_copy(
        update={
            "cursor": str(STATE.seq),
            "generated_at": _now(),
            "location": STATE.location[1],
            "settings": STATE.pos_settings(),
            "menu_items": STATE.menu_items(),
            "open_orders": STATE.open_orders(),
            "open_shifts": STATE.open_shifts(),
            "shift_orders": STATE.shift_orders(),
            "cash_movements": STATE.cash_of_open_shifts(),
        }
    )


@device.get("/sync/pull", summary="What changed after a cursor")
def pull_pos_changes(
    location_id: Annotated[UUID, Query()],
    cursor: Annotated[str, Query(description="From the snapshot or from the last pull.")],
    limit: Annotated[
        int, Query(ge=1, le=500, description="The most changes one page may carry.")
    ] = 200,
) -> PullResponse:
    """Menu, floor, staff, location and settings changes, plus every order, shift and cash
    movement that changed, as whole merged documents, oldest change first. Includes what this
    same device pushed, so the device ends up with exactly what the server has. The answer's
    `cursor` is where the page ends: nothing after it was sent, nothing before it is sent
    again."""
    page = STATE.pull(cursor, limit)
    return PullResponse(
        cursor=page.cursor,
        has_more=page.has_more,
        reset_required=page.reset_required,
        changes=page.changes,
        server_time=_now(),
    )


@device.post("/sync/push", summary="Send what the device created or changed")
def push_pos_changes(body: PushRequest) -> PushResponse:
    """Whole documents, merged by id on the server. Safe to send twice. A sale that already
    happened is never refused: when something looks wrong the document is stored and comes
    back with flags for a manager. A push gives no cursor: pull next, from the cursor you
    already hold, to get the merged documents back."""
    now = _now()
    return PushResponse(results=STATE.push(body, received_at=now), server_time=now)


@office.get("/orders", summary="List orders", **perm(P.reports_read))
def list_orders(
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    status: Annotated[p.OrderStatus | None, Query()] = None,
    staff_id: Annotated[UUID | None, Query()] = None,
    flagged: Annotated[bool | None, Query(description="Only orders with sync flags.")] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[p.OrderSummary]:
    orders = [o for _, o in STATE.orders.values() if status is None or o.status is status]
    return page([demo.order_summary(o) for o in orders], limit, cursor)


@office.get("/orders/{id}", summary="Read an order with its full trail", **perm(P.reports_read))
def get_order(id: UUID) -> p.Order:
    if id not in STATE.orders:
        raise not_found("order")
    return STATE.orders[id][1]


@office.get("/shifts", summary="List cash shifts", **perm(P.reports_read))
def list_shifts(
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    status: Annotated[p.ShiftStatus | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[p.Shift]:
    return page([s for _, s in STATE.shifts.values()], limit, cursor)


@office.get("/shifts/{id}", summary="Read a shift report", **perm(P.reports_read))
def get_shift_report(id: UUID) -> p.ShiftReport:
    """The same numbers the device prints at the end of a shift, computed by the server."""
    if id not in STATE.shifts:
        raise not_found("shift")
    return STATE.shift_report(id)
