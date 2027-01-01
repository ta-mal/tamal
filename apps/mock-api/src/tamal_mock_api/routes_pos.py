"""The POS device's three calls, and the back office's read-only view of what was sold."""

import datetime as dt
import json
from collections.abc import Callable, Coroutine
from dataclasses import replace
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.routing import APIRoute
from pydantic import AwareDatetime
from starlette.types import Message

from tamal_contracts import pos as p
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.identity import StaffSession
from tamal_contracts.permissions import Permission as P
from tamal_contracts.permissions import permissions_of, pin_session_permissions
from tamal_contracts.sync import (
    MAX_PUSH_BYTES,
    PosSnapshot,
    PullResponse,
    PushRequest,
    PushResponse,
)
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES, Caller, pos_staff, proof_keys
from tamal_mock_api.kit import (
    ApiError,
    CursorParam,
    DeviceAuth,
    Limit,
    PushKey,
    device_bearer,
    forbidden,
    not_found,
    page,
    perm,
    user_bearer,
)
from tamal_mock_api.routes_qr_pay import note_outbox
from tamal_mock_api.sales_review import Caller as ReviewCaller
from tamal_mock_api.state import STATE
from tamal_pos_core import UNCHECKED
from tamal_pos_core.blind_count import may_see_drawer_cash
from tamal_pos_core.station_screen import note_screen, station_screens
from tamal_pos_core.strays import decode_stray_cursor, encode_stray_cursor, stray_payments_page

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])
office = APIRouter(prefix="/v1", tags=["Orders and shifts"], dependencies=[Depends(user_bearer)])
# Test-only routes, in no contract: the real API answers 404 to them.
mock = APIRouter(prefix="/mock", include_in_schema=False)


@mock.post("/orders/{id}/discard")
def discard_order(id: UUID) -> Response:
    """Cancels an open order a browser test left on the shared mock (204), or says there is none
    (404: it was never pushed, or it is no longer open)."""
    cancelled = STATE.discard_open_order(id, dt.datetime.now(dt.UTC))
    return Response(status_code=404 if cancelled is None else 204)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _caller(auth: DeviceAuth, request: Request) -> Caller:
    """The device behind the request: the one the token names, or the demo device. #1764: with
    the request's `X-Mock-Scope`, whose team (`roster.py`) it sees."""
    found = DEVICES.caller(auth.credentials if auth else None)
    scope = request.headers.get("x-mock-scope")
    if found.paired:
        DEVICES.device_scopes[found.device.id] = scope  # #1927: the test's tablets list
    return replace(found, scope=scope)


def _numbers(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split(".") if part.isdigit())


def _current_app(request: Request) -> None:
    """Below the minimum the app must update. A push is never answered this: what an old app
    sold must still arrive (the push route does not ask). The app says its version in
    `X-Tamal-App-Version`, on every request."""
    version = request.headers.get("x-tamal-app-version")
    least = demo.POS_SETTINGS.min_app_version
    if version is not None and _numbers(version) < _numbers(least):
        raise ApiError(
            426,
            ErrorCode.upgrade_required,
            f"app version {version} is below {least}",
            "Hay que actualizar la app para seguir sincronizando.",
        )


ThisDevice = Annotated[Caller, Depends(_caller)]
# Since v0.47.0 (#870): the device's outbox as it pulls (section 9, the freshness gate). The real
# API declares the same two (`mermia_api.v1.pos_sync`).
OutboxCount = Annotated[
    int | None,
    Query(ge=0, le=1_000_000, description="Documents waiting in the device's outbox."),
]
OutboxOldestAt = Annotated[
    AwareDatetime | None,
    Query(description="When the oldest of them was made; null or absent when none waits."),
]
# TM-2116: the station whose Cocina screen this device shows now; the real API declares the same.
ScreenStation = Annotated[
    UUID | None,
    Query(
        description="TM-2116: the station whose Cocina screen this device shows now; absent "
        "when it shows none. The server notes its own clock for that station "
        "(`station_screens`)."
    ),
]
CurrentApp = Depends(_current_app)

# What the mock answered to a push, by device and key: a repeat gets the same answer.
_PUSHED: dict[tuple[UUID, str], tuple[str, PushResponse]] = {}


@device.get(
    "/snapshot",
    summary="Everything a device needs to sell at one location",
    dependencies=[CurrentApp],
)
def get_pos_snapshot(location_id: Annotated[UUID, Query()], caller: ThisDevice) -> PosSnapshot:
    """Call it once after pairing, and again whenever a pull answers `reset_required`.
    Then keep up to date with the pull, starting from `cursor`. A device that starts in the
    middle of a shift gets what the open shifts are made of: their cash movements and the
    orders already paid in them. The PIN verifiers are made for the device that asks."""
    snap = demo.snapshot()
    now = _now()
    left = STATE.left_shifts(now)
    open_orders, shift_orders = STATE.open_orders(), STATE.shift_orders(now)
    return snap.model_copy(
        update={
            "cursor": str(STATE.seq),
            "generated_at": now,
            "location": STATE.location[1],
            "settings": STATE.pos_settings(),
            "menu_categories": demo.for_device(STATE.categories()),
            "menu_items": STATE.menu_items(),
            "modifier_groups": STATE.modifier_groups(),
            "stations": STATE.stations(),  # TM-2116: with "Recibe en pantalla" as set
            "staff": pos_staff(caller.verifier_key, caller.scope),
            "open_orders": open_orders,
            "open_shifts": STATE.open_shifts(),
            "shift_orders": shift_orders,
            # #1576: with the payouts of the card tips of the orders it sends
            "cash_movements": STATE.snapshot_cash(left, [*open_orders, *shift_orders]),
            "payment_shifts": STATE.payment_shifts(now),
            "left_shifts": left,
            "kitchen": STATE.kitchen.status(caller.scope),  # #1837
        }
    )


@device.get("/sync/pull", summary="What changed after a cursor", dependencies=[CurrentApp])
def pull_pos_changes(
    location_id: Annotated[UUID, Query()],
    cursor: Annotated[str, Query(description="From the snapshot or from the last pull.")],
    caller: ThisDevice,
    limit: Annotated[
        int, Query(ge=1, le=500, description="The most changes one page may carry.")
    ] = 200,
    outbox_count: OutboxCount = None,
    outbox_oldest_at: OutboxOldestAt = None,
    screen_station_id: ScreenStation = None,
) -> PullResponse:
    """Menu, floor, staff, location and settings changes, plus every order, shift and cash
    movement that changed, as whole merged documents, oldest change first. Includes what this
    same device pushed, so the device ends up with exactly what the server has. The answer's
    `cursor` is where the page ends: nothing after it was sent, nothing before it is sent
    again. Since v0.47.0 (#870) send `outbox_count` and `outbox_oldest_at` on every pull: the
    guest checkout's freshness gate reads them (section 9)."""
    # #1927: every device's latest report, for a manager's list of the tablets ("1 sin subir";
    # a pull that says nothing is unknown, as on the real server)
    DEVICES.outbox[caller.device.id] = (outbox_count, _now())
    # Mock only: since #1927 every tablet reports its outbox, and browser tests share one mock,
    # so a test tablet that keeps its sales would close the guest checkout's gate for every other
    # test. The mock's gate hears the demo device (no token) alone, as its own tests use it.
    if not caller.paired:
        note_outbox(caller.device.id, outbox_count)
    # #1764: with the team's changes, each person's verifier made for this device
    page = STATE.pull(cursor, limit, verifier_key=caller.verifier_key, scope=caller.scope)
    now = _now()
    # TM-2116: per device, so a screen that closed or moved to another station ends its sighting
    # at its next pull. The real API keeps only its location's active stations (#2124); the mock,
    # whose stations are fixed, keeps any a screen names, so a test's own station (added to its
    # tablets' download) works too.
    STATE.screens = note_screen(STATE.screens, caller.device.id, screen_station_id, now)
    return PullResponse(
        cursor=page.cursor,
        has_more=page.has_more,
        reset_required=page.reset_required,
        # #1837: the kitchen mark that stands, on every page whether it changed or not
        changes=page.changes.model_copy(update={"kitchen": STATE.kitchen.status(caller.scope)}),
        server_time=now,
        station_screens=station_screens(STATE.screens, None),
    )


def _too_large() -> ApiError:
    return ApiError(
        413,
        ErrorCode.payload_too_large,
        f"a push is at most {MAX_PUSH_BYTES} bytes",
        "El envío es demasiado grande. Envía las órdenes en partes más pequeñas.",
    )


class _ByteCountedRoute(APIRoute):
    """Reads the body itself before anything parses it, counting the bytes as they arrive, and
    stops at `MAX_PUSH_BYTES`. A chunked body has no Content-Length, and a header can say less
    than what follows: only the bytes read count (contract section 5.2)."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def counted(request: Request) -> Response:
            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_PUSH_BYTES:
                raise _too_large()  # said up front: no need to read it
            body = bytearray()
            async for chunk in request.stream():
                body += chunk
                if len(body) > MAX_PUSH_BYTES:
                    raise _too_large()
            whole = bytes(body)

            async def replay() -> Message:
                return {"type": "http.request", "body": whole, "more_body": False}

            return await handler(Request(request.scope, replay))

        return counted


def push_pos_changes(
    body: PushRequest, caller: ThisDevice, idempotency_key: PushKey = None
) -> PushResponse:
    """Whole documents, merged by id on the server. Safe to send twice, with or without a
    key. A sale that already happened is never refused: when something looks wrong the
    document is stored and comes back with flags for a manager. A push gives no cursor: pull
    next, from the cursor you already hold, to get the merged documents back. An app below
    the minimum version may still push: this operation never answers `426`. Each document is
    checked on its own: one that does not pass the models comes back `rejected` (code
    `invalid`) and the others are merged anyway."""
    # The size was checked by `_ByteCountedRoute`, on the bytes read, before the body was parsed.
    # The key stands for the documents: the time of the attempt is not part of them. They are
    # compared as JSON with sorted keys, so the same documents always match, also a rejected one.
    documents = json.dumps(body.model_dump(mode="json", exclude={"sent_at"}), sort_keys=True)
    if idempotency_key is not None:
        before = _PUSHED.get((caller.device.id, idempotency_key))
        if before is not None and before[0] != documents:
            raise ApiError(
                409,
                ErrorCode.idempotency_conflict,
                "this Idempotency-Key was used for other documents",
                "No se pudo enviar. Se intentará de nuevo.",
            )
        if before is not None:
            return before[1]
    # #1927: as the real server (`app.pos_push_begin`), no report stands after a push begins
    DEVICES.outbox.pop(caller.device.id, None)
    now = _now()
    # Who did what is checked for a device the mock paired; the demo device is taken at its
    # word (the device the push names, no PIN proofs), so an app that has no pairing yet can
    # still be developed against the mock. The real endpoint has no such exception.
    if caller.paired:
        results = STATE.push(
            body,
            received_at=now,
            device_id=caller.device.id,
            proof_keys=proof_keys(caller.verifier_key, caller.scope),
            scope=caller.scope,
        )
    else:
        # Without a token only the demo devices may be named: a paired device's work is
        # taken only from that device, with its token.
        if body.device_id not in {d.id for d in demo.DEVICES}:
            raise ApiError(
                401,
                ErrorCode.unauthenticated,
                "a push without a token may only name a demo device",
                "Hay que entrar de nuevo.",
            )
        # #1837: with the request's scope, whose kitchen (closed or not) the push meets
        results = STATE.push(
            body,
            received_at=now,
            device_id=body.device_id,
            proof_keys=UNCHECKED,
            scope=caller.scope,
        )
    answer = PushResponse(results=results, server_time=now)
    if idempotency_key is not None:
        _PUSHED[(caller.device.id, idempotency_key)] = (documents, answer)
    return answer


device.add_api_route(
    "/sync/push",
    push_pos_changes,
    methods=["POST"],
    summary="Send what the device created or changed",
    responses={
        409: {
            "model": ErrorResponse,
            "description": "`idempotency_conflict`: this key was used for other documents.",
        },
        413: {
            "model": ErrorResponse,
            "description": "`payload_too_large`: the body is over 1 MiB. Send fewer documents.",
        },
    },
    route_class_override=_ByteCountedRoute,
)


@device.post(
    "/sessions",
    status_code=201,
    summary="Get a token for a PIN session",
    description="For the calls outside `/v1/pos/*` that a person who entered with a PIN may "
    "make (`GET /v1/me` says which). The body is the PIN session the device wrote when the "
    "PIN was typed; its proof is what is checked. Ask within minutes of the PIN; ask again "
    "with the same session when the token runs out. Needs the network: a PIN session works "
    "without it for everything the POS does.",
)
def start_pin_session(body: p.PinSession, caller: ThisDevice) -> StaffSession:
    session = DEVICES.staff_session(body, caller)
    STATE.pin_sessions.setdefault(body.id, body.model_copy(update={"flags": []}))
    return session


@device.get(
    "/shifts/{id}/report",
    summary="Read a shift report from a device",
    description="The same report as `GET /v1/shifts/{id}`, for a shift of the device's "
    "location: the server's count to print at the end of a shift. Since v0.143.0 (#1666, the "
    "blind count): a shift still open answers `403` `forbidden`, since its report holds what "
    "the drawer should hold; someone who may reopen reads it with `GET /v1/shifts/{id}`.",
)
def get_pos_shift_report(id: UUID, caller: ThisDevice) -> p.ShiftReport:
    if id not in STATE.shifts:
        raise not_found("shift")
    report = STATE.shift_report(id)
    # #1666 (proposed, "conteo-ciego"): a device token names nobody, so an open drawer's figure
    # is never a device's (the real API's `pos_report`)
    if not may_see_drawer_cash([], counted=report.shift.close is not None):
        raise forbidden()
    return report


@office.get("/orders", summary="List orders", **perm(P.reports_read))
def list_orders(
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    status: Annotated[p.OrderStatus | None, Query()] = None,
    staff_id: Annotated[UUID | None, Query()] = None,
    flagged: Annotated[bool | None, Query(description="Only orders with sync flags.")] = None,
    table_id: Annotated[
        UUID | None, Query(description="Only orders at this table (since v0.9).")
    ] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[p.OrderSummary]:
    orders = [
        o
        for _, o in STATE.orders.values()
        if (status is None or o.status is status) and (table_id is None or o.table_id == table_id)
    ]
    return page([demo.order_summary(o) for o in orders], limit, cursor)


@office.get("/orders/{id}", summary="Read an order with its full trail", **perm(P.reports_read))
def get_order(id: UUID) -> p.Order:
    if id not in STATE.orders:
        raise not_found("order")
    return STATE.orders[id][1]


@office.get(
    "/shifts",
    summary="List cash shifts",
    description="Since v0.173.0 (#1743, the blind count): a shift still open is listed only to "
    "someone who may reopen (`pos.reopen`), since its float and the values its tablets sent add "
    "up to what its drawer should hold; any other reader (support) gets the counted shifts only.",
    **perm(P.reports_read),
)
def list_shifts(
    caller: ReviewCaller,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    status: Annotated[p.ShiftStatus | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[p.Shift]:
    held = pin_session_permissions(caller.role) if caller.pin else permissions_of(caller.role)
    shifts = [
        s
        for _, s in STATE.shifts.values()
        if (status is None or s.status is status)
        and (location_id is None or s.location_id == location_id)
        and (start is None or s.business_date >= start)
        and (end is None or s.business_date <= end)
        and may_see_drawer_cash(held, counted=s.close is not None)
    ]
    return page(shifts, limit, cursor)


@office.get("/shifts/{id}", summary="Read a shift report", **perm(P.reports_read))
def get_shift_report(id: UUID, caller: ReviewCaller) -> p.ShiftReport:
    """The same numbers the device prints at the end of a shift, computed by the server.

    Since v0.143.0 (#1666, the blind count): a shift still open answers only someone who may
    reopen (`pos.reopen`), `403` `forbidden` to anyone else; a counted one, any reader."""
    if id not in STATE.shifts:
        raise not_found("shift")
    report = STATE.shift_report(id)
    held = pin_session_permissions(caller.role) if caller.pin else permissions_of(caller.role)
    if not may_see_drawer_cash(held, counted=report.shift.close is not None):
        raise forbidden()
    return report


@office.get(
    "/shifts/{id}/stray-payments",
    summary="List every stray payment of a shift",
    description="Since v0.26 (#416): every payment `stray_payments` of the shift report would "
    "list, not only its 50, in the order the report keeps them: the biggest `amount` + `tip` "
    "first, then the earliest, so the first page of 50 is the report's list. For an owner, "
    "admin or manager with their own account, never a PIN session.",
    **perm(P.sales_review),
)
def list_stray_payments(
    id: UUID, caller: ReviewCaller, limit: Limit = 50, cursor: CursorParam = None
) -> Page[p.StrayPayment]:
    if caller.pin or P.sales_review not in permissions_of(caller.role):
        raise ApiError(
            403,
            ErrorCode.forbidden,
            "Missing the permission for this operation.",
            "No tienes permiso para hacer esto.",
        )
    try:  # the cursor before the shift, as the real API
        after = None if cursor is None else decode_stray_cursor(cursor)
    except ValueError:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The cursor is not one this API wrote.",
            "Revisa los datos e intenta de nuevo.",
            details=[ErrorDetail(field="cursor", message="unknown cursor")],
        ) from None
    if id not in STATE.shifts:
        raise not_found("shift")
    rows, last = stray_payments_page(
        STATE.shifts[id][1],
        [order for _, order in STATE.orders.values()],
        shifts=[shift for _, shift in STATE.shifts.values()],
        after=after,
        limit=limit,
    )
    return Page[p.StrayPayment](
        items=rows, next_cursor=None if last is None else encode_stray_cursor(last)
    )
