"""How a POS device stays in step with the server (docs/tamal/03-api-contract.md section 5).

1. `GET /v1/pos/snapshot`: everything a device needs for one location, plus a cursor.
2. `GET /v1/pos/sync/pull?cursor=`: what changed after that cursor.
3. `POST /v1/pos/sync/push`: the documents the device created or changed. Safe to repeat.

A push is checked one document at a time (`check_document`): a document that does not pass the
models comes back `rejected` with code `invalid`, and the rest of the push is merged as usual.
"""

import json
from enum import StrEnum
from typing import Annotated, Literal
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


_JSON_OBJECT: TypeAdapter[dict[str, JsonValue]] = TypeAdapter(dict[str, JsonValue])


def _readable_id(doc: dict[str, JsonValue]) -> UUID | None:
    raw = doc.get("id")
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _raw_document(value: object) -> dict[str, JsonValue]:
    doc = _JSON_OBJECT.validate_python(value)
    if _readable_id(doc) is None:
        raise ValueError("every document needs a readable `id` (a UUID), so its result can name it")
    return doc


def _raw[M: BaseModel](model: type[M]) -> PlainValidator:
    """A pushed document kept raw, so each one is checked on its own (`check_document`). The
    published schema is still the model's, so OpenAPI and the generated client keep typing the
    list as whole documents (`Order[]`)."""
    return PlainValidator(_raw_document, json_schema_input_type=model)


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
    orders: list[RawOrder] = Field(default=[], max_length=200)
    shifts: list[RawShift] = Field(default=[], max_length=50)
    cash_movements: list[RawCashMovement] = Field(default=[], max_length=200)


class PushOutcome(StrEnum):
    applied = "applied"  # new to the server
    merged = "merged"  # the server had it and learned something
    unchanged = "unchanged"  # the server already had all of it
    rejected = "rejected"  # see `code`; never used for a sale that passes the models


class PushRejection(StrEnum):
    invalid = "invalid"  # the document does not pass the contract's models


class PushEntity(StrEnum):
    order = "order"
    shift = "shift"
    cash_movement = "cash_movement"


class PushResult(Model):
    entity: PushEntity
    id: UUID
    outcome: PushOutcome
    flags: list[SyncFlag] = []
    code: PushRejection | None = Field(default=None, description="Why it was rejected.")
    message: str | None = Field(
        default=None,
        description=(
            "For a developer: the fields that failed and the rule each broke. It may name ids "
            "and field names the device sent, never free-text values such as names or notes."
        ),
    )


class PushResponse(Model):
    results: list[PushResult]
    cursor: Cursor = Field(description="Pull from here to get the merged documents back.")
    server_time: AwareDatetime


def check_document[T: Model](
    model: type[T], entity: PushEntity, raw: dict[str, JsonValue]
) -> T | PushResult:
    """One pushed document, checked as if it had arrived on its own: the typed document, or a
    `rejected` result with code `invalid`. The message lists the failing fields and the rule
    each broke. It may name ids and field names the device sent (a line's id, an unknown
    field), never free-text values such as names or notes."""
    try:
        # JSON mode, exactly as the wire would have been checked (strict centavos, no floats).
        return model.model_validate_json(json.dumps(raw))
    except ValidationError as exc:
        doc_id = _readable_id(raw)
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
