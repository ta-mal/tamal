"""#1904 (proposed, "nota-factura"): a guest asks for a factura at the table.

The waiter types the guest's RFC and email on the tablet (`PUT /v1/pos/factura-requests/{id}`,
saved offline and sent like a mark); a manager reads the pending ones in Caja
(`GET /v1/factura-requests`, `pos.reopen`) and marks each done after making the factura outside
Tamal (`POST /v1/pos/factura-requests/{id}/done`, with the manager's PIN session).

The server never refuses a well-formed request: a wrong RFC, email or postal code, or an order it
does not know yet, is stored and FLAGGED (`FacturaFlag`). Only lengths are refused (`422`). The
RFC, the email and the other fields are personal data: never logged, never echoed by an
acknowledgement or an error, never in an audit value.

The rules below are pure: the tablet uses the same ones to guide the waiter (`apps/app`), the
server only to flag. They take the value as the tablet keeps it: an RFC trimmed and UPPER-CASE
(the caller normalises; `rfc_ok("taco900101ab1")` is `False`), an email trimmed.
"""

import re
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field

from tamal_contracts.common import Model
from tamal_contracts.pos import PinSession

__all__ = [
    "GENERIC_RFCS",
    "TAX_REGIMES",
    "FacturaDoneIn",
    "FacturaFlag",
    "FacturaRequest",
    "FacturaRequestAck",
    "FacturaRequestIn",
    "FacturaStatus",
    "email_ok",
    "postal_code_ok",
    "rfc_ok",
]

GENERIC_RFCS = frozenset({"XAXX010101000", "XEXX010101000"})
"""SAT's generic RFCs: "público en general" and "extranjero". Valid, but a factura to them cannot
be deducted."""

TAX_REGIMES: dict[str, str] = {
    "601": "General de Ley Personas Morales",
    "603": "Personas Morales con Fines no Lucrativos",
    "605": "Sueldos y Salarios",
    "606": "Arrendamiento",
    "612": "Personas Físicas con Actividades Empresariales y Profesionales",
    "616": "Sin obligaciones fiscales",
    "621": "Incorporación Fiscal",
    "625": "Plataformas Tecnológicas",
    "626": "Régimen Simplificado de Confianza",
}
"""The SAT regime codes the form offers, with their labels."""

# ASCII only: `\d` would take other scripts' digits. Month 01-12, day 01-31 (the day is not
# checked against the month).
_DATE = r"[0-9]{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12][0-9]|3[01])"
_RFC_MORAL = re.compile(rf"[A-ZÑ&]{{3}}{_DATE}[A-Z0-9]{{3}}")
_RFC_FISICA = re.compile(rf"[A-ZÑ&]{{4}}{_DATE}[A-Z0-9]{{3}}")
_EMAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
_POSTAL = re.compile(r"[0-9]{5}")
EMAIL_MAX = 254


def rfc_ok(value: str) -> bool:
    """12 characters (persona moral) or 13 (persona física): letters, a YYMMDD date, a
    homoclave. Upper-case, already trimmed."""
    return bool(_RFC_MORAL.fullmatch(value) or _RFC_FISICA.fullmatch(value))


def email_ok(value: str) -> bool:
    """`something@something.something`, no spaces, at most 254 characters."""
    return len(value) <= EMAIL_MAX and bool(_EMAIL.fullmatch(value))


def postal_code_ok(value: str) -> bool:
    """Exactly five ASCII digits."""
    return bool(_POSTAL.fullmatch(value))


class FacturaFlag(StrEnum):
    rfc_invalid = "rfc_invalid"
    email_invalid = "email_invalid"
    postal_code_invalid = "postal_code_invalid"
    order_unknown = "order_unknown"


class FacturaStatus(StrEnum):
    pending = "pending"
    done = "done"


class FacturaRequestIn(Model):
    """The body of the PUT. Only lengths are refused; the format is flagged, never refused."""

    order_id: UUID
    check_id: UUID | None = None
    rfc: str = Field(min_length=1, max_length=20, description="Personal data.")
    email: str = Field(min_length=1, max_length=EMAIL_MAX, description="Personal data.")
    name: str | None = Field(default=None, max_length=254, description="Name or razón social.")
    postal_code: str | None = Field(default=None, max_length=10)
    tax_regime: str | None = Field(default=None, max_length=10, description="A SAT code.")
    requested_at: AwareDatetime = Field(description="By the clock of the tablet.")
    requested_by: UUID = Field(description="The staff member at the tablet.")


class FacturaDoneIn(Model):
    """The body of `POST /v1/pos/factura-requests/{id}/done`: a PIN session may not write outside
    `/v1/pos/*` (contract 5.7), so the manager's PIN session typed on this tablet rides in the
    body, checked as the cook's is for a sold-out mark."""

    pin_session: PinSession


class FacturaRequestAck(Model):
    """Never echoes the personal data."""

    id: UUID
    outcome: Literal["applied", "unchanged"] = Field(
        description="`applied`: a new id, stored. `unchanged`: the server already had this id "
        "and rewrote nothing (the first write wins)."
    )
    flags: list[FacturaFlag]


class FacturaRequest(Model):
    """What a manager reads (`pos.reopen`)."""

    id: UUID
    location_id: UUID
    order_id: UUID
    check_id: UUID | None
    folio: str | None = Field(description="Null while the server does not know the order.")
    table_label: str | None
    total: int | None = Field(
        description="Centavos: the check's total when `check_id` is given, else the order's. "
        "Null when `check_id` names no check of this order (never the order's total instead)."
    )
    rfc: str
    email: str
    name: str | None
    postal_code: str | None
    tax_regime: str | None
    requested_at: AwareDatetime
    requested_by: UUID | None
    requested_by_name: str | None
    flags: list[FacturaFlag]
    status: FacturaStatus
    done_at: AwareDatetime | None
    done_by_name: str | None
    repeat_ids: list[UUID] = Field(
        default_factory=list,
        description='Since TM-2325 (proposed, "factura-unica"): in the `pending` list, the other '
        "pending requests of the same check (same order and `check_id`) this row covers (the "
        "same RFC and email, and no name, postal code or regime this row lacks or has otherwise), "
        "oldest first: the list shows one row per check, the earliest request, whose data wins. "
        "Marking this row done marks them done too; a request of the check with other or more "
        "data is not here and stays pending. From `done`: the ones this call marked done with it. Empty "
        "in the `done` list, which shows each request marked done as stored.",
    )
    data_differs: bool = Field(
        default=False,
        description="Since TM-2325: in the `pending` list, some other request of this check "
        "(pending or already done) gave data this row does not cover: another RFC or email, or "
        'a name, postal code or regime this row lacks or has otherwise. Caja says "Datos '
        "distintos, revisa\"; a pending one is the check's row once this one is done. A request "
        "that one of its check already done covers is not pending.",
    )
