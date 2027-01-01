"""How a POS device stays in step with the server (docs/tamal/03-api-contract.md section 5).

1. `GET /v1/pos/snapshot`: everything a device needs for one location, plus a cursor.
2. `GET /v1/pos/sync/pull?cursor=`: what changed after that cursor.
3. `POST /v1/pos/sync/push`: the documents the device created or changed. Safe to repeat.

A push is checked one document at a time (`check_document`): a document that does not pass the
models comes back `rejected` with code `invalid`, and the rest of the push is merged as usual.
"""

import datetime as dt
import json
import re
from collections.abc import Iterable
from enum import StrEnum
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    Field,
    JsonValue,
    PlainValidator,
    TypeAdapter,
    ValidationError,
)
from pydantic_core import to_jsonable_python

from tamal_contracts.catalog import Area, MenuCategory, MenuItem, ModifierGroup, Station, Table
from tamal_contracts.common import Model, Pct, Rate
from tamal_contracts.identity import Location, PosStaff, ReasonOption, TenantRef
from tamal_contracts.kitchen import KitchenStatus
from tamal_contracts.pos import CashMovement, Order, PinSession, Shift, SyncFlag

Cursor = str  # opaque: only ever echo back what the server gave you

# The largest body a push may have: 1 MiB. Beyond it the answer is `413`, whatever the
# number of documents. A device keeps well below it and sends the rest in the next push.
MAX_PUSH_BYTES = 1_048_576
# The largest one pushed document may be, as JSON: 256 KiB. A bigger one comes back `rejected`
# with code `invalid` before the models read it, and the rest of the push is merged as usual.
MAX_DOCUMENT_BYTES = 262_144
# The flags of a document are the server's marks, and it adds them after a document came in
# under the limit (`clock_skew`, `business_date_adjusted`, `identity_unverified`, ...): the
# first 1 KiB of them is outside the limit, so a mark never gets a sale refused (#1016). All
# the flags together are a few hundred bytes; what a device pads beyond the room counts.
FLAGS_ROOM_BYTES = 1_024

# The calendar a pushed instant may have (#1009): outside it the server holds the instant at
# the edge. Whole seconds, so both edges are written as 20 characters, the shortest the server
# ever writes an instant (#1016). `tamal_pos_core.calendar` holds documents to these.
EARLIEST_INSTANT = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
LAST_INSTANT = dt.datetime(2199, 12, 31, 23, 59, 59, tzinfo=dt.UTC)
_EDGE_LENGTH = 20
# Any text the models read as an instant starts with a digit or a sign (after any spaces). The
# guard does not know the many forms, so it takes every such string and every number for one:
# that only makes the unread check more lenient, and the exact check follows the read.
_INSTANT_TEXT = re.compile(r"^\s*[+-]?\d")


def _held_in_calendar(value: Any) -> Any:
    if isinstance(value, dt.datetime):
        return min(max(value, EARLIEST_INSTANT), LAST_INSTANT)
    if isinstance(value, dict):
        return {key: _held_in_calendar(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_held_in_calendar(item) for item in value]
    return value


def held_document_size(doc: BaseModel) -> int:
    """`document_size` of the document as the server stores it: as the server writes it, with
    every instant before 1970 or from 2200 on held at its 20-character edge (#1026)."""
    held = _held_in_calendar(doc.model_dump())
    return document_size(json.loads(json.dumps(held, default=to_jsonable_python)))


def _most_a_clock_could_save(value: Any) -> int:
    """An upper bound of the bytes holding far-off instants could take off an unread document:
    every string that starts like an instant and every number is counted at its length beyond
    what the edge takes (20 characters and their quotes)."""
    if isinstance(value, str):
        if len(value) > _EDGE_LENGTH and _INSTANT_TEXT.match(value):
            return len(value) - _EDGE_LENGTH
        return 0
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return max(0, len(json.dumps(value)) - (_EDGE_LENGTH + 2))
    if isinstance(value, dict):
        return sum(_most_a_clock_could_save(item) for item in value.values())
    if isinstance(value, list):
        return sum(_most_a_clock_could_save(item) for item in value)
    return 0


def document_size(document: dict[str, Any]) -> int:
    """The size, in bytes, that `MAX_DOCUMENT_BYTES` limits: the document as JSON, with the
    first `FLAGS_ROOM_BYTES` of its flags left out. ASCII only, so the length is the size in
    bytes."""
    flags = document.get("flags")
    if not isinstance(flags, list):
        return len(json.dumps(document))
    rest = {key: value for key, value in document.items() if key != "flags"}
    return len(json.dumps(rest)) + max(0, len(json.dumps(flags)) - FLAGS_ROOM_BYTES)


class CardTerminalRef(Model):
    """Since v0.78.0 (#1399, proposed): a card terminal of the location, for the cashier to say
    which one a card payment went through. Never its percentage (that is for the back office)."""

    id: UUID
    name: Annotated[str, Field(min_length=1, max_length=120)]
    starts_on: dt.date
    ends_on: dt.date | None = Field(
        default=None, description="The last day in use, included; none: still in use."
    )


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
    # Since v0.47.0 (#870, proposed): pay at the table by QR (contract section 9).
    qr_pay_enabled: bool = Field(
        default=False, description="Guests may pay this location's tables by QR."
    )
    qr_pay_hold_seconds: int = Field(
        default=600, ge=60, le=1800, description="How long a guest's checkout holds a check."
    )
    qr_pay_device_window_seconds: int = Field(
        default=1800,
        ge=60,
        le=86400,
        description="Freshness gate: the POS devices seen in this window must all be fresh.",
    )
    qr_pay_fresh_seconds: int = Field(
        default=90,
        ge=10,
        le=3600,
        description="Freshness gate: a device is fresh when it pulled this recently and said "
        "its outbox was empty.",
    )
    qr_system_actor_id: UUID | None = Field(
        default=None,
        description="The location's system actor ('Pago con QR'): `created_by` and `by` of the "
        "facts the server makes. Null until the location has one.",
    )
    card_terminals: list[CardTerminalRef] = Field(
        default=[],
        description="Since v0.78.0 (#1399): this location's card terminals, ended ones too "
        "(never deleted), oldest first; the device offers the ones in use on the order's "
        "business day. A change is a `settings` change in a pull.",
    )
    qr_system_device_id: UUID | None = Field(
        default=None,
        description="The location's system device ('QR'): `device_id` of the facts the server "
        "makes. The app trusts a QR event only when it comes from this device.",
    )


LEFT_SHIFTS_DAYS = 16
"""Since v0.94.0 (#1487): how many days after its close a snapshot still sends a closed shift that
left a waiter's cash (`PosSnapshot.left_shifts`): the days a device keeps a closed shift (the
next drawer's reach, 14, plus 2 for a cutoff or time-zone change). Since v0.95.0 (#1496) one whose
cash is not all received yet is sent whatever its age (at most `LEFT_SHIFTS_OWED_MAX` of those),
and a device keeps it as long."""

LEFT_SHIFTS_OWED_MAX = 100
"""Since v0.95.0 (#1496): at most how many closed shifts older than `LEFT_SHIFTS_DAYS` whose left
cash is still owed a snapshot sends in `left_shifts`, the latest closed first (then by id): a
bound on what a rogue device's closes could make every snapshot carry."""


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
        "those shifts: enough to work out their expected cash, and to reprint a receipt. "
        "Since v0.97.0 (#1507, proposed) also every order no longer open whose `business_date` "
        "is the location's business today (its `business_day_cutoff` applied), whatever shift "
        "it was paid in: a waiter's \"Mi turno\" counts her day's sales and tips, so they stay "
        "after a cashier closes the shift. `payment_shifts` names the closed shifts they were "
        "paid into. Since TM-1844 (proposed) the days are the last 7 business days, "
        "today and the 6 before: a device keeps such an order for those 7 days (a waiter finds a "
        'regular\'s last order in "Cuentas cerradas"), then drops it.'
    )
    cash_movements: list[CashMovement] = Field(
        description="Every cash movement of `open_shifts`, and since v0.94.0 (#1487) every "
        "receipt that names one of `left_shifts` (`CashMovement.from_shift_id`), and since "
        "v0.98.0 (#1511) every receipt that names one of `open_shifts` (another drawer received "
        "a waiter's cash of that shift), each with the corrections of those receipts."
    )
    left_shifts: list[Shift] = Field(
        default=[],
        description="Since v0.94.0 (#1487, proposed): the location's closed shifts, closed at "
        "most `LEFT_SHIFTS_DAYS` days before the server's clock, whose close left a waiter's "
        "cash with her (`ShiftClose.hand_ins_left`); since v0.95.0 (#1496) also an older one "
        "whose left cash is not all received yet (an amount in `hand_ins_left` above what the "
        "receipts of the location that name it received, their corrections applied; at most "
        "`LEFT_SHIFTS_OWED_MAX` of those, the latest closed first). With the receipts that "
        "name them (in `cash_movements`) a device shows what is still to receive: the next "
        "cashier's Caja and the waiter's \"Mi turno\". A device keeps a closed shift as long (it "
        "prunes one closed longer ago whose cash was all received, and keeps the receipts of one "
        "it keeps), so a snapshot and the pulls hold the same.",
    )
    payment_shifts: list[Shift] = Field(
        default=[],
        description="Since v0.10 (#380): the location's shifts that are not open and that a "
        "payment of `open_orders` or `shift_orders` names, by id. With `open_shifts` they are "
        "every shift those orders were paid into, so a device's own shift report lists no "
        "false stray and decides each sale as the server does. Since v0.14 (#408) it also holds "
        "the closed shift that is the drawer of a payment taken after its shift's close (section "
        "5.5 rule 3), so a device that starts in an earlier-opened shift of the register picks "
        "the server's drawer. Since v0.19 (#410) that drawer is counted in the location's open "
        "days (`location.closed_weekdays`), which the device uses for its own sum too. Since "
        "v0.23 (#410), when no shift of the register was open as the payment was taken, the "
        "drawer is the first one opened after it.",
    )
    kitchen: KitchenStatus | None = Field(
        default=None,
        description='Since #1837 (proposed, "ultima-llamada"): the kitchen mark that '
        "stands at the location (last call, closed or open). Null from an older server: open.",
    )


class Changes[T](Model):
    upserts: list[T] = []
    deleted_ids: list[UUID] = []


class PullChanges(Model):
    location: Location | None = Field(
        default=None,
        description="The location, whole, when its name, time zone, day cutoff, receipt "
        "header, address or closed weekdays changed (since v0.19 a device counts a register's "
        "next drawer with `closed_weekdays`, #410).",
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
    kitchen: KitchenStatus | None = Field(
        default=None,
        description='Since #1837 (proposed, "ultima-llamada"): the kitchen mark that '
        "stands at the location (last call, closed or open), on every page of every pull, "
        "whether it changed or not. Null from an older server: open.",
    )


class StationScreen(Model):
    """TM-2116: a Cocina screen showing a station, as the server last saw it pull."""

    station_id: UUID
    seen_at: AwareDatetime = Field(description="The server's clock when it answered that pull.")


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
    station_screens: list[StationScreen] = Field(
        default=[],
        description='TM-2116 (proposed, recommended default "recibe-en-pantalla"): for each '
        "station of the location a Cocina screen has shown, when the server last answered a "
        "pull of that screen (`screen_station_id`), on the server's clock. A station with "
        "`receives_on_screen` counts a send with no printer as reached while that is less than "
        "2 minutes before `server_time`. Empty when no screen was seen.",
    )


_JSON_OBJECT: TypeAdapter[dict[str, JsonValue]] = TypeAdapter(dict[str, JsonValue])


def document_id(doc: dict[str, JsonValue]) -> UUID | None:
    """The `id` of a raw pushed document, when it is a readable UUID."""
    raw = doc.get("id")
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def as_json(documents: Iterable[BaseModel]) -> list[dict[str, JsonValue]]:
    """Typed documents as a push carries them, for Python code that builds a `PushRequest`."""
    return [_JSON_OBJECT.validate_python(doc.model_dump(mode="json")) for doc in documents]


def _raw_document(value: Any) -> dict[str, JsonValue]:
    doc = _JSON_OBJECT.validate_python(value)
    if document_id(doc) is None:
        raise ValueError("every document needs a readable `id` (a UUID), so its result can name it")
    return doc


def _raw[M: BaseModel](model: type[M]) -> PlainValidator:
    """A pushed document kept raw, so each one is checked on its own (`check_document`). The
    published schema is still the model's, so OpenAPI and the generated client keep typing the
    list as whole documents (`Order[]`)."""
    return PlainValidator(_raw_document, json_schema_input_type=model)


RawPinSession = Annotated[dict[str, JsonValue], _raw(PinSession)]
RawOrder = Annotated[dict[str, JsonValue], _raw(Order)]
RawShift = Annotated[dict[str, JsonValue], _raw(Shift)]
RawCashMovement = Annotated[dict[str, JsonValue], _raw(CashMovement)]


class PushRequest(Model):
    """The envelope is checked strictly: an error in it, or a document with no readable `id`,
    answers 422 for the whole push. Each document is then checked on its own: one that does
    not pass the models comes back `rejected` with code `invalid`, and the rest is merged."""

    device_id: UUID
    location_id: UUID
    sent_at: AwareDatetime
    pin_sessions: list[RawPinSession] = Field(
        default=[],
        max_length=200,
        description="The PIN sessions the documents of this push were written in, when the "
        "server does not have them yet. They are taken first.",
    )
    orders: list[RawOrder] = Field(default=[], max_length=200)
    shifts: list[RawShift] = Field(default=[], max_length=50)
    cash_movements: list[RawCashMovement] = Field(default=[], max_length=200)


class PushOutcome(StrEnum):
    applied = "applied"  # new to the server
    merged = "merged"  # the server had it and learned something
    unchanged = "unchanged"  # the server already had all of it
    rejected = "rejected"  # see `code`; never used for a sale that passes the models


class PushEntity(StrEnum):
    pin_session = "pin_session"
    order = "order"
    shift = "shift"
    cash_movement = "cash_movement"


class PushRejection(StrEnum):
    """Why a pushed document was not stored. Each one is a bug in the client, a device in the
    wrong place or a manager's act the server does not allow yet, never a sale the server did
    not like."""

    wrong_location = "wrong_location"  # the document, or the push, is of another location
    wrong_device = "wrong_device"  # a PIN session of another device than the one pushing
    out_of_range = "out_of_range"  # an amount or a number beyond what the contract carries
    invalid = "invalid"  # the document does not pass the contract's models
    # TM-2264 (proposed, "recuento-marcado"): a shift whose new close is the closer's recount
    # allowed with her own PIN (`ShiftClose.authorized_by` is its `by`) while the server's staff
    # records show another active person of the location with a PIN who may reopen, or the
    # closer may not reopen herself. Nothing of the shift is stored; the first count stays.
    needs_second_manager = "needs_second_manager"


class PushResult(Model):
    entity: PushEntity
    id: UUID
    outcome: PushOutcome
    flags: list[SyncFlag] = []
    code: PushRejection | None = Field(
        default=None, description="Why it was rejected. Null for any other outcome."
    )
    message: str | None = Field(
        default=None,
        description="The same in words, for a developer. Not for a screen. For `invalid`: the "
        "fields that failed and the rule each broke. It may name ids and field names the device "
        "sent, never free-text values such as names or notes.",
    )


class PushResponse(Model):
    """One result per document. There is no cursor here on purpose: a push never moves a
    device's place in the sequence of changes. The next pull, from the cursor the device
    already holds, brings back what it pushed, merged, and everything else that changed."""

    results: list[PushResult]
    server_time: AwareDatetime


def check_document[T: Model](
    model: type[T], entity: PushEntity, raw: dict[str, JsonValue]
) -> T | PushResult:
    """One pushed document, checked as if it had arrived on its own: the typed document, or a
    `rejected` result with code `invalid`. The message lists the failing fields and the rule
    each broke. It may name ids and field names the device sent (a line's id, an unknown
    field), never free-text values such as names or notes. A document over
    `MAX_DOCUMENT_BYTES` is rejected the same way, unread, unless far-off instants written long
    could account for the excess: then it is read, and measured as the server writes it, with
    those instants held at the calendar's edge (#1026)."""
    text = json.dumps(raw)  # ASCII only, so its length is its size in bytes
    doc_id = document_id(raw)
    # Unread, but not past what a far-off clock written long could account for (#1026): the
    # exact measure, after those instants are held at the edge, follows the read.
    if document_size(raw) - _most_a_clock_could_save(raw) > MAX_DOCUMENT_BYTES:
        if doc_id is None:  # PushRequest only lets through documents with one
            raise ValueError("every document needs a readable `id`")
        return PushResult(
            entity=entity,
            id=doc_id,
            outcome=PushOutcome.rejected,
            code=PushRejection.invalid,
            message=f"(document): larger than {MAX_DOCUMENT_BYTES} bytes",
        )
    try:
        # JSON mode, exactly as the wire would have been checked (strict centavos, no floats).
        checked = model.model_validate_json(text)
        # #1023: the limit is of the document as the server writes it, the same basis as the
        # merge's: a device that writes instants shorter (`2300-01-01T00:00Z`) is answered here,
        # whole, never stored and then refused after the server wrote it back longer.
        # #1026: and after far-off instants are held at the edge (20 characters), as the merge
        # holds them, so a document is never refused only for its clock.
        if held_document_size(checked) > MAX_DOCUMENT_BYTES:
            if doc_id is None:
                raise ValueError("every document needs a readable `id`")
            return PushResult(
                entity=entity,
                id=doc_id,
                outcome=PushOutcome.rejected,
                code=PushRejection.invalid,
                message=f"(document): larger than {MAX_DOCUMENT_BYTES} bytes once written",
            )
        return checked
    except ValidationError as exc:
        if doc_id is None:  # PushRequest only lets through documents with one
            raise
        errors = exc.errors(include_input=False, include_url=False, include_context=False)
        message = "; ".join(
            f"{'.'.join(str(part) for part in e['loc']) or '(document)'}: {e['msg']}"
            for e in errors
        )
        return PushResult(
            entity=entity,
            id=doc_id,
            outcome=PushOutcome.rejected,
            code=PushRejection.invalid,
            message=message[:2000],
        )
