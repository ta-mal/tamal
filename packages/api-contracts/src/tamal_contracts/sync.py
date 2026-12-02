"""How a POS device stays in step with the server (docs/tamal/03-api-contract.md section 5).

1. `GET /v1/pos/snapshot`: everything a device needs for one location, plus a cursor.
2. `GET /v1/pos/sync/pull?cursor=`: what changed after that cursor.
3. `POST /v1/pos/sync/push`: the documents the device created or changed. Safe to repeat.
"""

from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field

from tamal_contracts.catalog import Area, MenuCategory, MenuItem, ModifierGroup, Station, Table
from tamal_contracts.common import Model, Pct, Rate
from tamal_contracts.identity import Location, PosStaff, ReasonOption, TenantRef
from tamal_contracts.pos import CashMovement, Order, PinSession, Shift, SyncFlag

Cursor = str  # opaque: only ever echo back what the server gave you

# The largest body a push may have: 1 MiB. Beyond it the answer is `413`, whatever the
# number of documents. A device keeps well below it and sends the rest in the next push.
MAX_PUSH_BYTES = 1_048_576


class PosSettings(Model):
    """The slice of the settings a device needs to sell offline."""

    currency: Literal["MXN"] = "MXN"
    default_tax_rate: Rate
    prices_include_tax: Literal[True] = True
    tip_presets_pct: list[Pct]
    void_reasons: list[ReasonOption]
    discount_reasons: list[ReasonOption]
    cash_movement_reasons: list[ReasonOption]
    waste_reasons: list[ReasonOption]
    min_app_version: str = Field(description="Below this the API answers 426 Upgrade Required.")


class PosSnapshot(Model):
    """Everything a device needs to work at one location from now on, also when it starts in
    the middle of a shift: the catalog, what is open, and what the open shifts are made of."""

    cursor: Cursor = Field(
        description="Where the snapshot stands in the location's sequence of changes: the "
        "first pull starts here and misses nothing."
    )
    generated_at: AwareDatetime
    tenant: TenantRef
    location: Location
    settings: PosSettings
    menu_categories: list[MenuCategory]
    menu_items: list[MenuItem]
    modifier_groups: list[ModifierGroup]
    areas: list[Area]
    tables: list[Table]
    stations: list[Station]
    staff: list[PosStaff]
    open_orders: list[Order]
    open_shifts: list[Shift]
    shift_orders: list[Order] = Field(
        description="Every order that is no longer open (closed or cancelled) and has a "
        "payment for one of `open_shifts`. With `open_orders` they are all the payments of "
        "those shifts: enough to work out their expected cash, and to reprint a receipt."
    )
    cash_movements: list[CashMovement] = Field(description="Every cash movement of `open_shifts`.")


class Changes[T](Model):
    upserts: list[T] = []
    deleted_ids: list[UUID] = []


class PullChanges(Model):
    location: Location | None = Field(
        default=None,
        description="The location, whole, when its name, time zone, day cutoff or receipt "
        "header changed.",
    )
    settings: PosSettings | None = None
    menu_categories: Changes[MenuCategory] = Changes[MenuCategory]()
    menu_items: Changes[MenuItem] = Changes[MenuItem]()
    modifier_groups: Changes[ModifierGroup] = Changes[ModifierGroup]()
    areas: Changes[Area] = Changes[Area]()
    tables: Changes[Table] = Changes[Table]()
    stations: Changes[Station] = Changes[Station]()
    staff: Changes[PosStaff] = Changes[PosStaff]()
    orders: list[Order] = Field(default=[], description="Whole merged documents, open or not.")
    shifts: list[Shift] = []
    cash_movements: list[CashMovement] = []


class PullResponse(Model):
    cursor: Cursor = Field(
        description="Where this page ends: the next pull starts here. Keep it only together "
        "with the changes of the page."
    )
    has_more: bool = Field(description="True: call again right away with the new cursor.")
    reset_required: bool = Field(
        default=False,
        description="True: the cursor is too old. Push your outbox, then take a snapshot.",
    )
    changes: PullChanges
    server_time: AwareDatetime


class PushRequest(Model):
    device_id: UUID
    location_id: UUID
    sent_at: AwareDatetime
    pin_sessions: list[PinSession] = Field(
        default=[],
        max_length=200,
        description="The PIN sessions the documents of this push were written in, when the "
        "server does not have them yet. They are taken first.",
    )
    orders: list[Order] = Field(default=[], max_length=200)
    shifts: list[Shift] = Field(default=[], max_length=50)
    cash_movements: list[CashMovement] = Field(default=[], max_length=200)


class PushOutcome(StrEnum):
    applied = "applied"  # new to the server
    merged = "merged"  # the server had it and learned something
    unchanged = "unchanged"  # the server already had all of it
    rejected = "rejected"  # malformed or not this device's location; never used for a real sale


class PushEntity(StrEnum):
    pin_session = "pin_session"
    order = "order"
    shift = "shift"
    cash_movement = "cash_movement"


class PushRejection(StrEnum):
    """Why a pushed document was not stored. Each one is a bug in the client or a device in
    the wrong place, never a sale the server did not like."""

    wrong_location = "wrong_location"  # the document, or the push, is of another location
    wrong_device = "wrong_device"  # a PIN session of another device than the one pushing
    out_of_range = "out_of_range"  # an amount or a number beyond what the contract carries


class PushResult(Model):
    entity: PushEntity
    id: UUID
    outcome: PushOutcome
    flags: list[SyncFlag] = []
    code: PushRejection | None = Field(
        default=None, description="Why it was rejected. Null for any other outcome."
    )
    message: str | None = Field(
        default=None, description="The same in words, for a developer. Not for a screen."
    )


class PushResponse(Model):
    """One result per document. There is no cursor here on purpose: a push never moves a
    device's place in the sequence of changes. The next pull, from the cursor the device
    already holds, brings back what it pushed, merged, and everything else that changed."""

    results: list[PushResult]
    server_time: AwareDatetime
