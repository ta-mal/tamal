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
from tamal_contracts.identity import Location, PosStaff, ReasonOption
from tamal_contracts.pos import CashMovement, Order, Shift, SyncFlag

Cursor = str  # opaque: only ever echo back what the server gave you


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
    cursor: Cursor
    generated_at: AwareDatetime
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


class Changes[T](Model):
    upserts: list[T] = []
    deleted_ids: list[UUID] = []


class PullChanges(Model):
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
    cursor: Cursor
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
    orders: list[Order] = Field(default=[], max_length=200)
    shifts: list[Shift] = Field(default=[], max_length=50)
    cash_movements: list[CashMovement] = Field(default=[], max_length=200)


class PushOutcome(StrEnum):
    applied = "applied"  # new to the server
    merged = "merged"  # the server had it and learned something
    unchanged = "unchanged"  # the server already had all of it
    rejected = "rejected"  # malformed or not this device's location; never used for a real sale


class PushEntity(StrEnum):
    order = "order"
    shift = "shift"
    cash_movement = "cash_movement"


class PushResult(Model):
    entity: PushEntity
    id: UUID
    outcome: PushOutcome
    flags: list[SyncFlag] = []
    message: str | None = None


class PushResponse(Model):
    results: list[PushResult]
    cursor: Cursor = Field(description="Pull from here to get the merged documents back.")
    server_time: AwareDatetime
