"""Wire types shared by every Tamal API model.

Rules (docs/tamal/03-api-contract.md section 1):
- JSON with snake_case names. Unknown request fields are an error; clients ignore unknown
  response fields.
- Money is an integer number of centavos. Never a float, never a string.
- Quantities, unit prices, percentages and rates are decimals sent as strings ("1.5"), so no
  client ever rounds them through a float. A JSON number is refused, also a whole one.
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
    """Only a string comes off the wire. A `Decimal` is what Python code builds a model with."""
    if isinstance(value, Decimal):
        return value
    if isinstance(value, bool | int | float):
        raise ValueError("send decimals as strings, for example '1.5'")
    if isinstance(value, str) and _PLAIN_DECIMAL.fullmatch(value):
        return Decimal(value)
    raise ValueError("not a plain decimal string")


def _to_wire(value: Decimal) -> str:
    """Shortest plain form: '1.50' -> '1.5', '100' -> '100'. Never an exponent."""
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _decimal(
    max_digits: int,
    decimal_places: int,
    description: str,
    example: str,
    *,
    least: int | None = None,
    above: int | None = None,
) -> Any:
    return (
        BeforeValidator(_to_decimal),
        Field(max_digits=max_digits, decimal_places=decimal_places, ge=least, gt=above),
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
MAX_CENTS = 2**53 - 1
Cents = Annotated[
    int,
    Field(strict=True, ge=-MAX_CENTS, le=MAX_CENTS, description="Integer centavos (MXN)."),
]
PositiveCents = Annotated[int, Field(strict=True, gt=0, le=MAX_CENTS, description="Centavos, > 0.")]
NonNegativeCents = Annotated[
    int, Field(strict=True, ge=0, le=MAX_CENTS, description="Centavos, >= 0.")
]
# The whole numbers of a POS document that are not money: how many times a modifier is taken,
# the number of a check, a seat, the guests at a table, the bills of one denomination. An
# integer and nothing else, like centavos, and small: no restaurant comes near 9,999 of any of
# them, and no client has to carry a number it cannot hold. `Count` starts at 1; `CountOrZero`
# is for the ones that can be none (times an order was reopened, bills counted).
MAX_COUNT = 9999
Count = Annotated[int, Field(strict=True, ge=1, le=MAX_COUNT)]
CountOrZero = Annotated[int, Field(strict=True, ge=0, le=MAX_COUNT)]
Qty = Annotated[Decimal, *_decimal(18, 6, "Quantity as a decimal string, up to 6 decimals.", "1.5")]
UnitPrice = Annotated[
    Decimal,
    *_decimal(20, 6, "Pesos per unit as a decimal string (not centavos), net of IVA.", "0.185"),
]
AlertLevel = Annotated[
    Decimal, *_decimal(28, 6, "How bad an alert is, higher is worse, as a decimal string.", "222")
]
Pct = Annotated[
    Decimal, *_decimal(7, 4, "Percent points as a decimal string: '34.1' means 34.1 %.", "34.1")
]
# A tax rate. Never negative: the tax inside a price would be negative too, and a rate of -1
# would divide by zero (money rule 7).
Rate = Annotated[
    Decimal,
    *_decimal(
        5,
        4,
        "Fraction as a decimal string: '0.16' means 16 %. From 0 to 9.9999, up to 4 decimals.",
        "0.16",
        least=0,
    ),
]
# TM-2105 (proposed): today's US dollar rate of a location, pesos per dollar. Above 0 (a dollar
# is worth something), below 10000 (8 digits, 4 of them decimals): `numeric(8,4)` in the
# database. The peso value of dollars at it is `money.usd_value`.
UsdRate = Annotated[
    Decimal,
    *_decimal(
        8,
        4,
        "Pesos per US dollar as a decimal string: '17.25'. Above 0, below 10000, up to 4 decimals.",
        "17.25",
        above=0,
    ),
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


class PaletteColor(StrEnum):
    """The closed palette for expense categories and charts (TM-2056). The key travels, never a
    hex code: each app decides how a color looks. The order is the one new categories take."""

    naranja = "naranja"
    lila = "lila"
    celeste = "celeste"
    rosa = "rosa"
    amarillo = "amarillo"
    azul = "azul"
    lima = "lima"
    arena = "arena"
    durazno = "durazno"
    gris = "gris"


class Page[T](Model):
    """One page of a list. Pass `next_cursor` back as `cursor` to get the next one."""

    items: list[T]
    next_cursor: str | None = None


class ErrorCode(StrEnum):
    """What went wrong, for the app to act on (contract section 2). `too_many_orders` is
    deprecated since v0.11 (#395): no server answers it, since a move of the Tamal start date
    is never refused for its size; it is removed in the next breaking change of the contract."""

    unauthenticated = "unauthenticated"  # no token, or one the server does not know
    device_revoked = "device_revoked"  # the token of a device that was un-paired
    session_expired = "session_expired"  # the token of a PIN session that ended
    forbidden = "forbidden"
    not_found = "not_found"
    validation_error = "validation_error"
    version_conflict = "version_conflict"
    conflict = "conflict"
    idempotency_conflict = "idempotency_conflict"
    plan_limit_reached = "plan_limit_reached"
    upgrade_required = "upgrade_required"
    rate_limited = "rate_limited"
    payload_too_large = "payload_too_large"
    pairing_code_invalid = "pairing_code_invalid"
    pairing_code_expired = "pairing_code_expired"
    pairing_code_used = "pairing_code_used"
    device_id_taken = "device_id_taken"  # the device id is already paired (elsewhere, or here)
    # v0.28 (#305): a pairing QR is refused until the restaurant's settings are saved.
    settings_not_saved = "settings_not_saved"
    # Held sales and the Tamal start date (contract 5.9). Which of the two 403s a server
    # answers, and to whom, follows ERMO's rule of 2026-12-08 (`ownerdate`, pos-sync.md).
    role_not_allowed = "role_not_allowed"  # the role may not do this at this location
    # the hold came from a change the caller took part in, or that can't be ruled out (v0.10.2)
    cannot_clear_own_hold = "cannot_clear_own_hold"
    not_held = "not_held"  # nothing to clear: not held, or already cleared
    not_informational = "not_informational"  # only a merged_away row can be acknowledged
    sr_sales_on_or_after = "sr_sales_on_or_after"  # SR sales loaded on the new date or later
    held_sales_in_range = "held_sales_in_range"  # a day going back to SR has a held sale
    # Deprecated since v0.11 (#395): never answered. Removed in the next breaking change.
    too_many_orders = "too_many_orders"
    # Pay at the table by QR (v0.47.0, #870, proposed; contract section 9).
    table_token_invalid = "table_token_invalid"  # unknown, rotated, revoked or malformed: alike
    qr_pay_disabled = "qr_pay_disabled"  # the location has pay-at-table off
    bill_stale = "bill_stale"  # the freshness gate is closed: a tablet may hold changes
    nothing_due = "nothing_due"
    checkout_active = "checkout_active"  # someone at the table is paying this check now
    too_many_checkouts = "too_many_checkouts"  # the check's starts in 30 minutes are used up
    webhook_signature_invalid = "webhook_signature_invalid"
    not_a_qr_payment = "not_a_qr_payment"  # only a QR payment is refunded through Tamal
    payment_already_reversed = "payment_already_reversed"
    qr_pay_not_ready = "qr_pay_not_ready"  # `details` name the blockers
    unavailable = "unavailable"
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
