"""Who is using the app, where, and on which device."""

import datetime as dt
import re
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, field_validator, model_validator

from tamal_contracts.catalog import OFF_MENU_PIN_ABOVE
from tamal_contracts.common import (
    NOT_BLANK,
    Code,
    Model,
    Name,
    PaletteColor,
    Pct,
    PositiveCents,
    Rate,
)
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
        pattern=r"^[0-9]{3}$",
        description="The tax regime: its code in the SAT's catalog (c_RegimenFiscal), the "
        "same one an invoice carries.",
        examples=["601", "612", "626"],
    )
    place_of_issue: str | None = Field(
        default=None,
        pattern=r"^[0-9]{5}$",
        description="The postal code the sale is issued from ('lugar de expedición'), as an "
        "invoice needs it.",
        examples=["44100"],
    )
    address: str | None = None
    phone: str | None = None
    footer: str | None = None


QUICK_NOTES_MAX = 12
QUICK_NOTE_MAX_LENGTH = 40


def _quick_notes(notes: list[str] | None) -> list[str] | None:
    """Trimmed, one to 40 characters, no comma (the order's note joins them with commas), no
    two alike whatever the case, at most 12."""
    if notes is None:
        return None
    trimmed = [n.strip() for n in notes]
    for n in trimmed:
        if not n or len(n) > QUICK_NOTE_MAX_LENGTH or "," in n:
            raise ValueError(
                f"a quick note is 1 to {QUICK_NOTE_MAX_LENGTH} characters and has no comma"
            )
    if len(trimmed) > QUICK_NOTES_MAX:
        raise ValueError(f"at most {QUICK_NOTES_MAX} quick notes")
    if len({n.casefold() for n in trimmed}) != len(trimmed):
        raise ValueError("a quick note appears twice")
    return trimmed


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
    # Since v0.61.0 (#1201, proposed): what the location tells its POS devices to offer.
    quick_notes: list[str] = Field(
        default=[],
        description="The one-tap notes of the POS note sheet ('Sin cebolla'), in order. Up to 12, "
        "1 to 40 characters, no comma. Empty: the app offers its starter list.",
        examples=[["Sin cebolla", "Bien dorado"]],
    )
    seats_enabled: bool = Field(
        default=False,
        description="The POS order shows the seat strip (1, 2, 3...) and the split by seat.",
    )
    # TODO: #1423 a switch for this on the location settings screen (set only with PATCH today).
    waiters_collect: bool = Field(
        default=False,
        description="Since v0.79.0 (#1250, proposed): waiters of this location may take "
        "payments at the table ('Los meseros pueden cobrar'). Off: a waiter holds no `pos.pay`. "
        "On: the app and the push check treat a waiter as holding `pos.pay`, and only that. "
        "Her cash counts in the cashier tablet's open shift (`ShiftReport.hand_ins`).",
    )
    # TODO: #1937 store it per location and set it on the settings screen.
    off_menu_pin_above: PositiveCents = Field(
        default=OFF_MENU_PIN_ABOVE,
        description='Since #1930 (proposed, recommended default "platillo-libre"): '
        "the most a dish not on the menu (`MenuItem.off_menu`) may cost a unit, with IVA, "
        "without a manager's PIN. Up to it any waiter rings it; above it the tablet asks a "
        "manager's PIN (`OrderLine.price_approval`), and a line pushed above it without a proven "
        "one is stored and raises `price_changed`. The same value everywhere until it is stored "
        "per location: 30000 ($300.00).",
    )
    version: int

    _notes = field_validator("quick_notes")(_quick_notes)


class LocationCreate(Model):
    name: Name
    timezone: str
    address: str | None = None
    business_day_cutoff: dt.time = dt.time(5, 0)
    closed_weekdays: list[Weekday] = []
    receipt: ReceiptHeader = ReceiptHeader()
    quick_notes: list[str] = []
    seats_enabled: bool = False
    waiters_collect: bool = False

    _notes = field_validator("quick_notes")(_quick_notes)


class LocationUpdate(Model):
    name: Name | None = None
    timezone: str | None = None
    address: str | None = None
    business_day_cutoff: dt.time | None = None
    closed_weekdays: list[Weekday] | None = None
    receipt: ReceiptHeader | None = None
    quick_notes: list[str] | None = Field(
        default=None, description="Send `[]` to go back to the app's starter list."
    )
    seats_enabled: bool | None = None
    waiters_collect: bool | None = None

    _notes = field_validator("quick_notes")(_quick_notes)
    version: int | None = Field(
        default=None, description="Send it to get a 409 instead of overwriting."
    )


class ReasonOption(Model):
    """One entry of a pick list (void reasons, waste reasons, ...)."""

    code: Code
    label_es: Name


class ChartColors(Model):
    """The color of each concept in the charts. Profit and sales keep their own fixed colors."""

    supplies: PaletteColor
    payroll: PaletteColor
    expenses: PaletteColor
    fixed_costs: PaletteColor
    commissions: PaletteColor
    dish_cost: PaletteColor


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
    chart_colors: ChartColors
    version: int


IVA_RATES = (Decimal("0.16"), Decimal("0.08"))
"""The only default rates a restaurant may save: IVA 16 %, or 8 % in the border zone (v0.28)."""


MAX_TIPS = 10
MAX_REASONS = 50


class TenantSettingsUpdate(Model):
    default_tax_rate: Rate | None = Field(
        default=None, description="IVA 16 % ('0.16') or the border zone's 8 % ('0.08') only."
    )
    target_food_cost_pct: Pct | None = None
    card_fee_pct: Pct | None = None
    tip_presets_pct: list[Pct] | None = None
    variance_tolerance_pct: Pct | None = None
    void_reasons: list[ReasonOption] | None = None
    discount_reasons: list[ReasonOption] | None = None
    cash_movement_reasons: list[ReasonOption] | None = None
    waste_reasons: list[ReasonOption] | None = None
    chart_colors: ChartColors | None = Field(
        default=None, description="All six concepts: it replaces the saved ones."
    )
    version: int | None = Field(
        default=None, description="Send it to get a 409 instead of overwriting."
    )

    @field_validator("tip_presets_pct")
    @classmethod
    def _tips(cls, tips: list[Decimal] | None) -> list[Decimal] | None:
        if tips is not None and (len(tips) > MAX_TIPS or any(not 0 <= t <= 100 for t in tips)):
            raise ValueError(f"at most {MAX_TIPS} tips, each from 0 to 100")
        return tips

    @field_validator("target_food_cost_pct", "card_fee_pct", "variance_tolerance_pct")
    @classmethod
    def _percent(cls, pct: Decimal | None) -> Decimal | None:
        if pct is not None and not 0 <= pct <= 100:
            raise ValueError("a percentage from 0 to 100")
        return pct

    @field_validator("void_reasons", "discount_reasons", "cash_movement_reasons", "waste_reasons")
    @classmethod
    def _reasons(cls, reasons: list[ReasonOption] | None) -> list[ReasonOption] | None:
        if reasons is not None and (
            len(reasons) > MAX_REASONS or len({r.code for r in reasons}) != len(reasons)
        ):
            raise ValueError(f"at most {MAX_REASONS} reasons, each with its own code")
        return reasons

    @field_validator("default_tax_rate")
    @classmethod
    def _iva_only(cls, rate: Decimal | None) -> Decimal | None:
        if rate is not None and rate not in IVA_RATES:
            raise ValueError("default_tax_rate must be 0.16 or 0.08")
        return rate


class UserRef(Model):
    id: UUID
    name: Name
    email: str | None = None


class TenantRef(Model):
    id: UUID
    name: Name


class SessionKind(StrEnum):
    account = "account"  # a person's own login
    pin = "pin"  # a PIN typed on a paired device


class Me(Model):
    """The answer to 'who am I and what may I see'. The app builds its navigation from this."""

    session: SessionKind = SessionKind.account
    user: UserRef = Field(
        description="For a PIN session: the staff member (their staff id and first name)."
    )
    tenant: TenantRef
    role: Role
    permissions: list[Permission] = Field(
        description="What this session may call. A PIN session has its role's permissions "
        "less the ones that need an account (`PIN_SESSION_EXCLUDED_PERMISSIONS`; since v0.30 "
        "`costing.read` too, so no dish cost or margin) and, since v0.29, less the back-office "
        "writes it does not make (`PIN_SESSION_HELD_WRITES`): it reads."
    )
    all_locations: bool
    locations: list[LocationRef]
    staff_id: UUID | None = Field(
        default=None, description="Set when this login is also a POS person."
    )
    device_id: UUID | None = Field(
        default=None, description="For a PIN session: the device it was opened on."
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
    editable: bool = Field(
        description="Whether the caller may change this person: every location they work at is in"
        " the caller's scope and the caller's role may touch theirs (only an owner touches an"
        " owner; a manager only cashier, waiter and kitchen). A screen hides its edit buttons"
        " when false; the server still refuses the write."
    )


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


_BASE64 = r"^[A-Za-z0-9+/]+={0,2}$"


class PinVerifier(Model):
    """Lets one paired device check a PIN with no network. Made for that device: it needs the
    verifier key the device got when it was paired (`PairResponse.verifier_key_b64`), so a
    copy of the device's database alone tests no guess. `tamal_contracts.pin` has the sums.
    The PIN itself never leaves the server."""

    algo: Literal["pbkdf2-sha256+device-key"] = "pbkdf2-sha256+device-key"
    digits: int = Field(ge=4, le=6, description="How many digits the PIN has.")
    iterations: int = Field(
        ge=100_000, le=5_000_000, description="PBKDF2 rounds. Outside these bounds: refuse it."
    )
    salt_b64: str = Field(min_length=24, pattern=_BASE64, description="16 bytes or more.")
    hash_b64: str = Field(
        min_length=44,
        max_length=44,
        pattern=_BASE64,
        description="HMAC-SHA-256(verifier key, 'tamal/pin-verifier/v1' + PBKDF2(PIN)): 32 bytes.",
    )


class PosStaff(Model):
    """A staff member as a POS device sees it (part of the snapshot)."""

    id: UUID
    display_name: Name
    role: Role
    permissions: list[Permission] = Field(
        description="What this person may do on the device, where they are in by PIN: since "
        "v0.32 (#648) the same list a PIN session of their role holds "
        "(`pin_session_permissions`), never the account's, so an offline tablet holds no "
        "`costing.read`, `purchasing.read` or finance permission either. The POS permissions "
        "are all there."
    )
    is_active: bool
    pin: PinVerifier | None


STAFF_TODAY_MAX = 500
"""`StaffTodayList.items` holds at most this many people: more than a location's staff."""


class StaffToday(Model):
    """Since v0.169.0 (#1736, proposed, recommended default "caja-con-fondo"): a person who
    typed their PIN on a device of the location during its business day (a PIN session, the
    POS's sign-in). Names a person, never money."""

    staff_id: UUID
    display_name: Name
    role: Role
    since: AwareDatetime = Field(
        description="Their first PIN session of the business day, by the device's clock."
    )


class StaffTodayList(Model):
    """Since v0.169.0 (#1736, proposed, "caja-con-fondo"): who works today at a location (a
    manager's "Hoy trabajan" on Caja), the first in first; a tie by name, then id."""

    location_id: UUID
    business_date: dt.date = Field(
        description="The location's business day now (its time zone and `business_day_cutoff`)."
    )
    items: list[StaffToday] = Field(max_length=STAFF_TODAY_MAX)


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
        pattern=r"^[A-Z0-9]{1,6}$",
        description="1 to 6 capitals or digits, unique in the location and never reused; "
        "starts every folio this device issues.",
        examples=["A"],
    )
    paired_at: AwareDatetime
    paired_by: UUID
    last_seen_at: AwareDatetime | None = None
    revoked_at: AwareDatetime | None = None
    pairing_code_id: UUID | None = Field(
        default=None,
        description="`PairingCode.id` of the QR this device was last paired with, so the "
        "manager's phone knows which tablet its QR made. Null for a device paired before "
        "v0.31.0.",
    )


MAX_CLOCK_AHEAD_MS = 10**13
"""About 317 years: wider than the calendar a stored instant is held to (1970 to 2199), and
exact in every JavaScript client. Not 2^53 - 1, which the TS client reads as money."""


class DeviceClock(Model):
    """TM-2153: a tablet whose clock was off at its latest push (`GET
    /v1/locations/{id}/device-clocks`). A manager is told, so the tablet is fixed."""

    device_id: UUID
    device_name: Name
    staff_id: UUID | None = Field(
        description="The person of the device's latest PIN session the server holds (the "
        "latest by when the server received it); null: it holds none."
    )
    staff_name: Name | None = Field(
        description="That person's display name, so a manager on a PIN session (who may not "
        'list the staff) reads "La tablet de Ana"; null with `staff_id`.'
    )
    ahead_ms: int = Field(
        strict=True,
        ge=-MAX_CLOCK_AHEAD_MS,
        le=MAX_CLOCK_AHEAD_MS,
        description="The device's clock less the server's at its latest push, in milliseconds: "
        "positive = ahead, negative = behind.",
        examples=[97_200_000],
    )
    seen_at: AwareDatetime = Field(description="The server's clock at that push.")


PAIRING_CODE_PREFIX = "tamal_pair_"
PAIRING_QR_PREFIX = "https://tamal.app/p#"
"""The QR is this plus the token: no server address (the app keeps its own) and no location
(the server knows it from the token). After `#`, a phone's camera never sends it anywhere."""

PAIRING_TYPED_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
"""32 symbols: capitals and digits without 0, O, 1 and I, which are read wrong."""
TYPED_CODE_PATTERN = r"^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$"


class PairingWay(StrEnum):
    """How a new device gets its code (v0.44.0, #319, proposed)."""

    qr = "qr"
    typed = "typed"


TypedPairingCode = Annotated[
    str,
    Field(
        pattern=TYPED_CODE_PATTERN,
        description="One-time pairing code for a register with no camera (v0.44.0, #319, "
        "proposed): 8 symbols of `PAIRING_TYPED_ALPHABET` in two groups of four, `K7QM-4XD2`. "
        "Shown on the manager's phone and typed on the register; good for 5 minutes and for "
        "one device, like the token. The app writes the dash and the capitals; the server "
        "takes only this shape.",
        examples=["K7QM-4XD2"],
    ),
]

PairingToken = Annotated[
    str,
    Field(
        pattern=rf"^{PAIRING_CODE_PREFIX}[A-Za-z0-9_-]{{43}}$",
        description="One-time pairing token: `tamal_pair_` + 32 random bytes as 43 base64url "
        "characters. Drawn as a QR on the manager's phone and scanned by the new device; "
        "nobody reads or types it (a register with no camera uses `TypedPairingCode`).",
        examples=[PAIRING_CODE_PREFIX + "Xq3J0vR8m2bYc7TzK1pWd9sLf4HgN6aEoUiVyB5rCkw"],
    ),
]


PairingEntry = PairingToken | TypedPairingCode
"""What a device sends to look a code up or to pair: the token its camera read, or the code
typed on a register with no camera."""

RETRY_SECRET_PATTERN = r"^[A-Za-z0-9_-]{43}$"
RetrySecret = Annotated[
    str,
    Field(
        pattern=RETRY_SECRET_PATTERN,
        description="32 random bytes as 43 base64url characters, made by the device for this "
        "code and kept until an answer arrives. Every repeat of the request carries the same "
        "one: the server keeps its SHA-256 when the code is spent, and pairs the same "
        "`device_id` again only with the same secret. Never logged; never shown.",
        examples=["Rk2vQ8xT1mWc9bYz3LpN7dHs5aJf0eUiKoG4tE6yX_w"],
    ),
]
APP_VERSION_MAX = 64
AppVersion = Annotated[
    str,
    Field(
        min_length=1,
        max_length=APP_VERSION_MAX,
        pattern=NOT_BLANK,
        description="The app's version: not blank, at most 64 characters.",
        examples=["1.4.2"],
    ),
]
DeviceName = Annotated[
    str,
    Field(
        min_length=1,
        max_length=120,
        pattern=NOT_BLANK,
        description="Not blank, at most 120 characters.",
    ),
]


class DeviceUpdate(Model):
    """`PATCH /v1/devices/{id}` (v0.25.0, #325, proposed): the only thing a manager changes about
    a device is its name; the name is cosmetic, so the last write wins."""

    name: DeviceName = Field(description="The device's new name ('Barra').", examples=["Barra"])


class PairingCodeCreate(Model):
    location_id: UUID
    device_name: DeviceName = Field(
        description="The new device's name, chosen on the manager's phone ('Caja 2').",
        examples=["Caja 2"],
    )
    way: PairingWay = Field(
        default=PairingWay.qr,
        description="`qr` (default): a token drawn as a QR. `typed` (v0.44.0, #319, proposed): "
        "a short code to type, for a register with no camera. Both pair one device in 5 minutes.",
    )


class PairingCode(Model):
    """A pairing QR or typed code: good for 5 minutes and for one device."""

    id: UUID = Field(
        description="Names this code (not the code itself: it pairs no one). The device paired "
        "with it has it as `Device.pairing_code_id`."
    )
    way: PairingWay = Field(default=PairingWay.qr, description="What was asked for.")
    code: PairingEntry
    qr_text: str | None = Field(
        default=None,
        description="`way` qr: the exact text to draw as the QR, `https://tamal.app/p#` + "
        "`code`; the server makes it, so a client never builds it. `way` typed: null, nothing "
        "to draw; show `code` to be typed.",
        examples=[
            PAIRING_QR_PREFIX + PAIRING_CODE_PREFIX + "Xq3J0vR8m2bYc7TzK1pWd9sLf4HgN6aEoUiVyB5rCkw"
        ],
    )
    location_id: UUID
    expires_at: AwareDatetime

    @model_validator(mode="after")
    def _qr_is_the_code(self) -> Self:
        typed = re.fullmatch(TYPED_CODE_PATTERN, self.code) is not None
        if self.way is PairingWay.typed:
            if not typed or self.qr_text is not None:
                raise ValueError("a typed code is the 4-4 code and has no qr_text")
        elif typed or self.qr_text != PAIRING_QR_PREFIX + self.code:
            raise ValueError("qr_text must be https://tamal.app/p# followed by the code")
        return self


class PairingCodeLookup(Model):
    code: PairingEntry


class PairingCodeInfo(Model):
    """What a pairing code is for, so the device can show it before the code is spent."""

    tenant: TenantRef
    location: LocationRef
    expires_at: AwareDatetime


class PairRequest(Model):
    code: PairingEntry
    device_id: UUID = Field(
        description="Generated once by the device and kept forever. The same code from the "
        "same `device_id` with the same `retry_secret` pairs again until the code expires, "
        "so a lost answer does not spend the code. A `device_id` already paired (to another "
        "location or restaurant, or still paired here) gets `409 device_id_taken`: the "
        "device makes a new id and tries again with the same code."
    )
    name: Name | None = Field(
        default=None,
        description="Ignored since v0.5: the device's name comes from the code "
        "(`PairingCodeCreate.device_name`).",
    )
    platform: DevicePlatform
    app_version: AppVersion
    retry_secret: RetrySecret


class PairResponse(Model):
    device: Device
    tenant: TenantRef
    location: LocationRef
    device_token: str = Field(
        description="Bearer token for /v1/pos/*. It does not expire: it stops working when "
        "the device is un-paired or paired again. Keep it in the device's protected store."
    )
    verifier_key_b64: str = Field(
        min_length=44,
        max_length=44,
        pattern=_BASE64,
        description="32 random bytes, for this device only. PIN verifiers and PIN proofs "
        "need it. Keep it in the protected store beside the token: never in the database, a "
        "preference, a log or a backup.",
    )


class Health(Model):
    """The answer of the one operation that needs no token: the server is there."""

    status: Literal["ok"] = "ok"
    api_version: str
    min_app_version: str
    server_time: AwareDatetime


class StaffSession(Model):
    """What the server gives for a PIN session it verified: a short-lived token for the
    operations outside `/v1/pos/*` that this person may call."""

    session_id: UUID
    staff_id: UUID
    token: str = Field(description="Bearer token, used where `userAuth` is asked for.")
    expires_at: AwareDatetime
    permissions: list[Permission]
