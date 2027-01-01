"""TM-161: `GET /v1/pos/snapshot` and `GET /v1/pos/sync/pull` (docs/tamal/03-api-contract.md
sections 5 and 5.5).

Tenant and location are the device's (its token), never the request's: the `location_id` the
contract's query carries must be the device's own, and any other answers `404` as another
tenant's row would. The scope (`pos.sync_read`) and the documents (`pos.documents.Reader`) are
read in one read-only `repeatable read` transaction as `service_role`, so they and the cursor
are one moment.

- Recording the day waited too long for the location's lock (`SyncDayBusy`): `503` with
  `Retry-After`; nothing changed, ask again.
- A location that is not the tenant's (P0002 from the database): `404`.
- An app below `min_app_version` (`X-Tamal-App-Version`): `426`. The push never answers it.

- Too many requests from one tablet (`pos_limits`, TM-330): `429` with `Retry-After`, before a
  connection is opened once the tablet is over its limit.

TODO: `Access-Control-Expose-Headers: Retry-After` when the API gets CORS for the web build
(contract section 2).
"""

from collections.abc import Callable, Sequence
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Query, Request
from pydantic import AwareDatetime

from mermia_api.pos import sync_read
from mermia_api.pos.documents import Reader
from mermia_api.pos.sync_read import CatalogEntity, PullScope, SnapshotScope
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.sync import Changes, PosSnapshot, PullChanges, PullResponse

from .errors import ApiError, not_found, unavailable
from .pos_config import app_version, at_least, min_app_numbers, min_app_version
from .pos_device import (
    PosClock,
    PosConnection,
    PosDevice,
    PosSecrets,
    note_outbox,
    secret_version_missing,
)
from .pos_limits import PullDevice, SnapshotDevice

RETRY_AFTER = 5
"""Seconds a device waits after a `503`: the day record's lock wait (`sync_read.LOCK_TIMEOUT`)."""

# Contract v0.47.0 (#870): the device's outbox as it pulls, for the guest checkout's freshness
# gate (contract section 9). The same two as the mock's (`tamal_mock_api.routes_pos`).
OutboxCount = Annotated[
    int | None,
    Query(ge=0, le=1_000_000, description="Documents waiting in the device's outbox."),
]
OutboxOldestAt = Annotated[
    AwareDatetime | None,
    Query(description="When the oldest of them was made; null or absent when none waits."),
]
ScreenStation = Annotated[
    UUID | None,
    Query(
        description="TM-2116: the station whose Cocina screen this device shows now; absent "
        "when it shows none. The server notes its own clock for that station "
        "(`station_screens`)."
    ),
]


def current_app(request: Request) -> None:
    """Below the minimum the app must update (`426`), and so must an app whose version cannot be
    read (`1.²`, letters): never a `500`. The header is not echoed. Without it the app is let in.
    The words are the mock's, without the version it echoes."""
    header = request.headers.get("x-tamal-app-version")
    if header is None:
        return
    version = app_version(header)
    if version is None or not at_least(version, min_app_numbers()):
        raise ApiError(
            426,
            ErrorCode.upgrade_required,
            f"this app version is below {min_app_version()}",
            "Hay que actualizar la app para seguir sincronizando.",
        )


router = APIRouter(
    prefix="/pos",
    tags=["POS sync"],
    dependencies=[Depends(current_app)],  # first: an old app is answered before anything else
    responses={
        426: {"model": ErrorResponse, "description": "`upgrade_required`: update the app."},
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)

LocationQuery = Annotated[UUID, Query(description="The device's own location.")]


def _reader(conn: PosConnection, device: PosDevice, secrets: PosSecrets) -> Reader:
    try:
        key = secrets.verifier_key(device.id, device.verifier_key_salt, device.verifier_key_version)
    except UnknownSecretVersion:
        raise secret_version_missing(device) from None
    return Reader(conn, device.tenant_id, device.location_id, key, secrets)


def _own_location(device: PosDevice, location_id: UUID) -> None:
    if location_id != device.location_id:
        raise not_found("location")


# TODO: #1688 include bills another device refunded a dish of into this register's shift.
def _snapshot(reader: Reader, scope: SnapshotScope, clock: PosClock) -> PosSnapshot:
    catalog, docs = scope.catalog, scope.documents
    return PosSnapshot(
        cursor=scope.cursor,
        generated_at=clock,
        tenant=reader.tenant(),
        location=reader.location(),
        settings=reader.settings(min_app_version()),
        menu_categories=reader.menu_categories(catalog["menu_category"]),
        menu_items=reader.menu_items(catalog["menu_item"]),
        modifier_groups=reader.modifier_groups(catalog["modifier_group"]),
        areas=reader.areas(catalog["area"]),
        tables=reader.tables(catalog["table"]),
        stations=reader.stations(catalog["station"]),
        staff=reader.staff(catalog["staff"]),
        open_orders=reader.orders(docs["open_orders"]),
        open_shifts=reader.shifts(docs["open_shifts"]),
        shift_orders=reader.orders(docs["shift_orders"]),
        cash_movements=reader.cash_movements(docs["cash_movements"]),
        payment_shifts=reader.shifts(docs["payment_shifts"]),
        left_shifts=reader.shifts(docs["left_shifts"]),
        kitchen=reader.kitchen(),  # #1837
    )


def _changes(reader: Reader, scope: PullScope) -> PullChanges:
    # #1837: the kitchen mark that stands, on every page, whether it changed or not
    kitchen = reader.kitchen()
    if scope.reset_required:
        return PullChanges(kitchen=kitchen)

    def changed[T](entity: CatalogEntity, read: Callable[[Sequence[UUID]], list[T]]) -> Changes[T]:
        return Changes[T](
            upserts=read(scope.upserts.get(entity, [])),
            deleted_ids=scope.deleted.get(entity, []),
        )

    return PullChanges(
        location=reader.location() if scope.location_changed else None,
        settings=reader.settings(min_app_version()) if scope.settings_changed else None,
        menu_categories=changed("menu_category", reader.menu_categories),
        menu_items=changed("menu_item", reader.menu_items),
        modifier_groups=changed("modifier_group", reader.modifier_groups),
        areas=changed("area", reader.areas),
        tables=changed("table", reader.tables),
        stations=changed("station", reader.stations),
        staff=changed("staff", reader.staff),
        orders=reader.orders(scope.orders),
        shifts=reader.shifts(scope.shifts),
        cash_movements=reader.cash_movements(scope.cash_movements),
        kitchen=kitchen,
    )


@router.get("/snapshot", summary="Everything a device needs to sell at one location")
def get_pos_snapshot(
    location_id: LocationQuery,
    secrets: PosSecrets,  # before the device: without the secret nothing is read
    device: SnapshotDevice,
    conn: PosConnection,
    clock: PosClock,
) -> PosSnapshot:
    """Call it once after pairing, and again whenever a pull answers `reset_required`. Then keep
    up to date with the pull, starting from `cursor`. The PIN verifiers are made for the device
    that asks."""
    _own_location(device, location_id)
    reader = _reader(conn, device, secrets)
    try:
        return sync_read.read_snapshot(
            conn, device.tenant_id, device.location_id, lambda s: _snapshot(reader, s, clock)
        )
    except sync_read.SyncDayBusy:
        raise unavailable(RETRY_AFTER) from None
    except psycopg.errors.NoDataFound:
        raise not_found("location") from None


@router.get("/sync/pull", summary="What changed after a cursor")
def pull_pos_changes(
    location_id: LocationQuery,
    cursor: Annotated[str, Query(description="From the snapshot or from the last pull.")],
    secrets: PosSecrets,
    device: PullDevice,
    conn: PosConnection,
    clock: PosClock,
    limit: Annotated[
        int,
        Query(ge=1, le=sync_read.MAX_PULL_LIMIT, description="The most changes one page carries."),
    ] = 200,
    outbox_count: OutboxCount = None,
    outbox_oldest_at: OutboxOldestAt = None,
    # TODO: #2124 keep the screen's clock per station and answer `station_screens`; until
    # then a station that receives on screen keeps #1130's warning on the real API.
    screen_station_id: ScreenStation = None,
) -> PullResponse:
    """Everything that changed after `cursor`, oldest first: catalog rows as `upserts` and
    `deleted_ids`, the location and the settings whole when they changed, orders, shifts and cash
    movements as whole merged documents (also what this device pushed). `has_more`: call again
    now with the answer's `cursor`. `reset_required`: push the outbox, then take a snapshot."""
    _own_location(device, location_id)
    reader = _reader(conn, device, secrets)
    # #879: the latest outbox per device, for the guest checkout's freshness gate. Kept even
    # when the pull itself waits on the day's lock (`503`): the device is alive and said so.
    note_outbox(conn, device.id, device.token_hash, outbox_count, outbox_oldest_at)

    def build(scope: PullScope) -> PullResponse:
        return PullResponse(
            cursor=scope.cursor,
            has_more=scope.has_more,
            reset_required=scope.reset_required,
            changes=_changes(reader, scope),
            server_time=clock,
        )

    try:
        return sync_read.read_pull(conn, device.tenant_id, device.location_id, cursor, limit, build)
    except sync_read.SyncDayBusy:
        raise unavailable(RETRY_AFTER) from None
    except psycopg.errors.NoDataFound:
        raise not_found("location") from None
