"""Wire types shared by every Tamal API model.

Rules (docs/tamal/03-api-contract.md section 1):
- JSON with snake_case names. Unknown request fields are an error; clients ignore unknown
  response fields.
- Money is an integer number of centavos. Never a float, never a string.
- Quantities, unit prices, percentages and rates are decimals sent as strings ("1.5"), so no
  client ever rounds them through a float.
- Instants carry a UTC offset. A business date is a plain date in the location's time zone.
- Ids are UUIDs. Anything a POS device creates gets its id on the device (UUIDv7).
"""

import re
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Any

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    WithJsonSchema,
)

_PLAIN_DECIMAL = re.compile(r"-?[0-9]+(\.[0-9]+)?")
_DECIMAL_PATTERN = r"^-?[0-9]+(\.[0-9]+)?$"


class Model(BaseModel):
    """Base of every contract model: unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")


def _to_decimal(value: Any) -> Any:
    if isinstance(value, bool | float):
        raise ValueError("send decimals as strings, for example '1.5'")
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, str) and _PLAIN_DECIMAL.fullmatch(value):
        return Decimal(value)
    raise ValueError("not a plain decimal string")


def _to_wire(value: Decimal) -> str:
    """Shortest plain form: '1.50' -> '1.5', '100' -> '100'. Never an exponent."""
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _decimal(max_digits: int, decimal_places: int, description: str, example: str) -> Any:
    return (
        BeforeValidator(_to_decimal),
        Field(max_digits=max_digits, decimal_places=decimal_places),
        PlainSerializer(_to_wire, return_type=str),
        WithJsonSchema(
            {
                "type": "string",
                "pattern": _DECIMAL_PATTERN,
                "description": description,
                "examples": [example],
            }
        ),
    )


# JSON numbers are doubles in every JavaScript client: stay inside the exact integer range.
Cents = Annotated[
    int,
    Field(strict=True, ge=-(2**53) + 1, le=2**53 - 1, description="Integer centavos (MXN)."),
]
PositiveCents = Annotated[int, Field(strict=True, gt=0, le=2**53 - 1, description="Centavos, > 0.")]
NonNegativeCents = Annotated[
    int, Field(strict=True, ge=0, le=2**53 - 1, description="Centavos, >= 0.")
]
Qty = Annotated[Decimal, *_decimal(18, 6, "Quantity as a decimal string, up to 6 decimals.", "1.5")]
UnitPrice = Annotated[
    Decimal,
    *_decimal(20, 6, "Pesos per unit as a decimal string (not centavos), net of IVA.", "0.185"),
]
Pct = Annotated[
    Decimal, *_decimal(7, 4, "Percent points as a decimal string: '34.1' means 34.1 %.", "34.1")
]
Rate = Annotated[
    Decimal, *_decimal(5, 4, "Fraction as a decimal string: '0.16' means 16 %.", "0.16")
]

Name = Annotated[str, Field(min_length=1, max_length=120)]
Note = Annotated[str, Field(min_length=1, max_length=500)]
# The database refuses blank text in every column. The POS documents refuse it here too, so a
# push that validates can be stored: at least one character that is not white space.
NOT_BLANK = r"\S"
Text = Annotated[str, Field(pattern=NOT_BLANK, description="Not empty and not only spaces.")]
NoteText = Annotated[
    str, Field(max_length=500, pattern=NOT_BLANK, description="Not empty and not only spaces.")
]
Code = Annotated[str, Field(min_length=1, max_length=60, pattern=r"^[a-z0-9_]+$")]


class BaseUnit(StrEnum):
    """Every ingredient is stored in exactly one of these."""

    g = "g"
    ml = "ml"
    pza = "pza"


class Page[T](Model):
    """One page of a list. Pass `next_cursor` back as `cursor` to get the next one."""

    items: list[T]
    next_cursor: str | None = None


class ErrorCode(StrEnum):
    unauthenticated = "unauthenticated"
    forbidden = "forbidden"
    not_found = "not_found"
    validation_error = "validation_error"
    version_conflict = "version_conflict"
    conflict = "conflict"
    idempotency_conflict = "idempotency_conflict"
    plan_limit_reached = "plan_limit_reached"
    upgrade_required = "upgrade_required"
    rate_limited = "rate_limited"
    internal = "internal"


class ErrorDetail(Model):
    field: str | None = None
    message: str


class ErrorBody(Model):
    code: ErrorCode
    message: str = Field(description="For developers, in English.")
    message_es: str = Field(description="For the person using the app, in Mexican Spanish.")
    details: list[ErrorDetail] = []
    request_id: str | None = None


class ErrorResponse(Model):
    """The body of every non-2xx answer."""

    error: ErrorBody
