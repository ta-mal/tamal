"""Who is using the app, where, and on which device."""

import datetime as dt
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field

from tamal_contracts.common import Code, Model, Name, Pct, Rate
from tamal_contracts.permissions import Permission, Role

Pin = Annotated[str, Field(pattern=r"^[0-9]{4,6}$", description="4 to 6 digits. Write-only.")]
Weekday = Annotated[int, Field(ge=1, le=7, description="ISO weekday: 1 = Monday, 7 = Sunday.")]


class LocationRef(Model):
    id: UUID
    name: Name


class ReceiptHeader(Model):
    """What is printed at the top and bottom of a receipt."""

    trade_name: str | None = Field(
        default=None,
        max_length=120,
        description="The name people know the place by ('nombre comercial'): the first line "
        "of a receipt. None: the location's name is printed.",
    )
    legal_name: str | None = None
    rfc: str | None = None
    tax_regime: str | None = Field(
        default=None,
        max_length=120,
        description="The tax regime as it is printed under the RFC: the SAT code and its name.",
        examples=["612 Personas Físicas con Actividades Empresariales y Profesionales"],
    )
    address: str | None = None
    phone: str | None = None
    footer: str | None = None


class Location(Model):
    id: UUID
    name: Name
    timezone: str = Field(examples=["America/Mexico_City"])
    address: str | None = None
    business_day_cutoff: dt.time = Field(
        description="Sales before this local time belong to the previous business date.",
        examples=["05:00:00"],
    )
    closed_weekdays: list[Weekday] = []
    receipt: ReceiptHeader = ReceiptHeader()
    version: int


class LocationCreate(Model):
    name: Name
    timezone: str
    address: str | None = None
    business_day_cutoff: dt.time = dt.time(5, 0)
    closed_weekdays: list[Weekday] = []
    receipt: ReceiptHeader = ReceiptHeader()


class LocationUpdate(Model):
    name: Name | None = None
    timezone: str | None = None
    address: str | None = None
    business_day_cutoff: dt.time | None = None
    closed_weekdays: list[Weekday] | None = None
    receipt: ReceiptHeader | None = None
    version: int | None = Field(
        default=None, description="Send it to get a 409 instead of overwriting."
    )


class ReasonOption(Model):
    """One entry of a pick list (void reasons, waste reasons, ...)."""

    code: Code
    label_es: str


class TenantSettings(Model):
    currency: Literal["MXN"] = "MXN"
    default_tax_rate: Rate = Field(description="IVA applied to new menu items.")
    prices_include_tax: Literal[True] = True
    target_food_cost_pct: Pct
    card_fee_pct: Pct = Field(description="What the bank keeps of each card payment.")
    tip_presets_pct: list[Pct]
    variance_tolerance_pct: Pct = Field(description="Default tolerance of a count difference.")
    void_reasons: list[ReasonOption]
    discount_reasons: list[ReasonOption]
    cash_movement_reasons: list[ReasonOption]
    waste_reasons: list[ReasonOption]
    version: int


class TenantSettingsUpdate(Model):
    default_tax_rate: Rate | None = None
    target_food_cost_pct: Pct | None = None
    card_fee_pct: Pct | None = None
    tip_presets_pct: list[Pct] | None = None
    variance_tolerance_pct: Pct | None = None
    void_reasons: list[ReasonOption] | None = None
    discount_reasons: list[ReasonOption] | None = None
    cash_movement_reasons: list[ReasonOption] | None = None
    waste_reasons: list[ReasonOption] | None = None
    version: int | None = None


class UserRef(Model):
    id: UUID
    name: Name
    email: str | None = None


class TenantRef(Model):
    id: UUID
    name: Name


class Me(Model):
    """The answer to 'who am I and what may I see'. The app builds its navigation from this."""

    user: UserRef
    tenant: TenantRef
    role: Role
    permissions: list[Permission]
    all_locations: bool
    locations: list[LocationRef]
    staff_id: UUID | None = Field(
        default=None, description="Set when this login is also a POS person."
    )


class Staff(Model):
    """A person who uses the POS. Not necessarily someone with a login."""

    id: UUID
    display_name: Name = Field(description="First name only: this is personal data.")
    role: Role
    location_ids: list[UUID]
    is_active: bool
    has_pin: bool
    user_id: UUID | None = None
    version: int


class StaffCreate(Model):
    display_name: Name
    role: Role
    location_ids: list[UUID] = Field(min_length=1)
    pin: Pin | None = None


class StaffUpdate(Model):
    display_name: Name | None = None
    role: Role | None = None
    location_ids: list[UUID] | None = None
    is_active: bool | None = None
    version: int | None = None


class PinSet(Model):
    pin: Pin


class PinVerifier(Model):
    """Lets a paired device check a PIN with no network. The PIN itself never leaves the server."""

    algo: Literal["pbkdf2-sha256"] = "pbkdf2-sha256"
    iterations: int = Field(ge=100_000)
    salt_b64: str
    hash_b64: str


class PosStaff(Model):
    """A staff member as a POS device sees it (part of the snapshot)."""

    id: UUID
    display_name: Name
    role: Role
    permissions: list[Permission]
    is_active: bool
    pin: PinVerifier | None


class DevicePlatform(StrEnum):
    ios = "ios"
    android = "android"
    macos = "macos"
    windows = "windows"
    web = "web"


class Device(Model):
    id: UUID
    name: Name
    location_id: UUID
    platform: DevicePlatform
    app_version: str
    folio_prefix: str = Field(
        description="Short code unique in the location; starts every folio this device issues.",
        examples=["A"],
    )
    paired_at: AwareDatetime
    paired_by: UUID
    last_seen_at: AwareDatetime | None = None
    revoked_at: AwareDatetime | None = None


class PairingCodeCreate(Model):
    location_id: UUID


class PairingCode(Model):
    code: str = Field(pattern=r"^[0-9]{6}$")
    location_id: UUID
    expires_at: AwareDatetime


class PairRequest(Model):
    code: str = Field(pattern=r"^[0-9]{6}$")
    device_id: UUID = Field(description="Generated once by the device and kept forever.")
    name: Name
    platform: DevicePlatform
    app_version: str


class PairResponse(Model):
    device: Device
    device_token: str = Field(
        description="Bearer token for /v1/pos/*. Shown once; store it safely."
    )
