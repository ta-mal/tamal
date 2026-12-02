"""The POS device's three calls, and the back office's read-only view of what was sold."""

import datetime as dt
from collections.abc import Callable
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import JsonValue

from tamal_contracts import pos as p
from tamal_contracts.common import Model, Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.sync import (
    PosSnapshot,
    PullChanges,
    PullResponse,
    PushEntity,
    PushRequest,
    PushResponse,
    PushResult,
    check_document,
)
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
    Then keep up to date with the pull, starting from `cursor`."""
    snap = demo.snapshot()
    return snap.model_copy(
        update={
            "cursor": str(STATE.seq),
            "generated_at": _now(),
            "open_orders": STATE.open_orders(),
            "open_shifts": STATE.open_shifts(),
        }
    )


@device.get("/sync/pull", summary="What changed after a cursor")
def pull_pos_changes(
    location_id: Annotated[UUID, Query()],
    cursor: Annotated[str, Query(description="From the snapshot, the last pull or the last push.")],
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> PullResponse:
    """Menu, floor, staff and settings changes, plus every order, shift and cash movement that
    changed, as whole merged documents. Includes what this same device pushed, so the device
    ends up with exactly what the server has."""
    seq = int(cursor) if cursor.isdigit() else 0
    return PullResponse(
        cursor=str(STATE.seq),
        has_more=False,
        changes=PullChanges(
            orders=STATE.orders_after(seq),
            shifts=STATE.shifts_after(seq),
            cash_movements=STATE.cash_after(seq),
        ),
        server_time=_now(),
    )


@device.post("/sync/push", summary="Send what the device created or changed")
def push_pos_changes(body: PushRequest) -> PushResponse:
    """Whole documents, merged by id on the server. Safe to send twice. A sale that already
    happened is never refused: when something looks wrong the document is stored and comes
    back with flags for a manager. Each document is checked on its own: one that does not pass
    the models comes back `rejected` (code `invalid`) and the others are merged anyway."""
    # TODO: the mock does not yet reject a document whose location_id differs from the envelope's.
    results = _each(p.Shift, PushEntity.shift, body.shifts, STATE.push_shift)
    results += _each(p.Order, PushEntity.order, body.orders, STATE.push_order)
    results += _each(p.CashMovement, PushEntity.cash_movement, body.cash_movements, STATE.push_cash)
    return PushResponse(results=results, cursor=str(STATE.seq), server_time=_now())


def _each[T: Model](
    model: type[T],
    entity: PushEntity,
    raws: list[dict[str, JsonValue]],
    push: Callable[[T], PushResult],
) -> list[PushResult]:
    results: list[PushResult] = []
    for raw in raws:
        doc = check_document(model, entity, raw)
        results.append(doc if isinstance(doc, PushResult) else push(doc))
    return results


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
    return demo.shift_report()
