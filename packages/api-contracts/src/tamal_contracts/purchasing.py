"""Suppliers, purchases and the suggested order list.

A purchase starts as a draft (typed, read from a CFDI XML, or read from a photo) and a person
confirms it. Only a confirmed purchase moves stock and prices.

v0 draft: Arturo owns this half of the contract.
"""

import datetime as dt
from enum import StrEnum
from uuid import UUID

from pydantic import AwareDatetime, Field

from tamal_contracts.common import (
    Cents,
    Model,
    Name,
    NonNegativeCents,
    Note,
    Pct,
    Qty,
    UnitPrice,
)
from tamal_contracts.identity import Weekday
from tamal_contracts.inventory import UnitName


class SupplierKind(StrEnum):
    cfdi = "cfdi"  # invoices with CFDI
    market = "market"  # market stalls, notes on paper
    other = "other"


class Supplier(Model):
    id: UUID
    name: Name
    kind: SupplierKind
    rfc: str | None = None
    contact_name: str | None = None
    phone: str | None = None
    delivery_days: list[Weekday] = []
    notes: Note | None = None
    is_active: bool = True
    version: int


class SupplierCreate(Model):
    name: Name
    kind: SupplierKind = SupplierKind.other
    rfc: str | None = None
    contact_name: str | None = None
    phone: str | None = None
    delivery_days: list[Weekday] = []
    notes: Note | None = None


class SupplierUpdate(Model):
    name: Name | None = None
    kind: SupplierKind | None = None
    rfc: str | None = None
    contact_name: str | None = None
    phone: str | None = None
    delivery_days: list[Weekday] | None = None
    notes: Note | None = None
    is_active: bool | None = None
    version: int | None = None


class CaptureMethod(StrEnum):
    manual = "manual"
    cfdi = "cfdi"
    photo = "photo"


class PurchaseStatus(StrEnum):
    draft = "draft"
    confirmed = "confirmed"
    reversed = "reversed"


class LineMatch(StrEnum):
    matched = "matched"  # we know which ingredient it is
    suggested = "suggested"  # a guess a person must confirm
    unmatched = "unmatched"  # a person must pick the ingredient


class PurchaseLine(Model):
    id: UUID
    description: str = Field(description="As the supplier wrote it.")
    ingredient_id: UUID | None = None
    match: LineMatch
    qty: Qty
    unit: UnitName
    unit_price: UnitPrice = Field(description="Pesos per `unit`, without IVA.")
    line_total: NonNegativeCents = Field(description="Without IVA.")
    qty_base: Qty | None = Field(
        default=None, description="In the ingredient's base unit, once matched."
    )
    price_change_pct: Pct | None = Field(
        default=None, description="Against the ingredient's last price."
    )


class PurchaseLineInput(Model):
    id: UUID | None = Field(default=None, description="Omit for a new line.")
    description: str | None = None
    ingredient_id: UUID | None = None
    qty: Qty
    unit: UnitName
    unit_price: UnitPrice
    remember_alias: bool = Field(
        default=False, description="Learn 'this supplier's description means this ingredient'."
    )


class Purchase(Model):
    id: UUID
    location_id: UUID
    supplier_id: UUID | None = Field(
        default=None, description="None until a draft's supplier is known."
    )
    supplier_name: str | None = None
    status: PurchaseStatus
    capture: CaptureMethod
    document_date: dt.date
    received_at: AwareDatetime | None = None
    cfdi_uuid: UUID | None = None
    file_id: UUID | None = Field(default=None, description="The XML or the photo it came from.")
    lines: list[PurchaseLine]
    subtotal: NonNegativeCents
    tax: NonNegativeCents
    total: NonNegativeCents
    created_by: UUID
    confirmed_by: UUID | None = None
    confirmed_at: AwareDatetime | None = None
    reverses_purchase_id: UUID | None = None
    note: Note | None = None
    version: int


class PurchaseSummary(Model):
    id: UUID
    location_id: UUID
    supplier_name: str | None = None
    status: PurchaseStatus
    capture: CaptureMethod
    document_date: dt.date
    total: NonNegativeCents
    unmatched_lines: int


class PurchaseCreate(Model):
    location_id: UUID
    supplier_id: UUID | None = None
    document_date: dt.date | None = None
    lines: list[PurchaseLineInput] = []
    tax: NonNegativeCents | None = Field(
        default=None, description="None = computed from the lines."
    )
    note: Note | None = None


class PurchaseUpdate(Model):
    """Drafts only. A confirmed purchase is corrected with a reversal."""

    supplier_id: UUID | None = None
    document_date: dt.date | None = None
    lines: list[PurchaseLineInput] | None = Field(
        default=None, description="The full list of lines."
    )
    tax: NonNegativeCents | None = None
    note: Note | None = None
    version: int | None = None


class CaptureUsage(Model):
    """Photo captures used this month against the plan's cap."""

    period: str = Field(pattern=r"^[0-9]{4}-[0-9]{2}$", examples=["2026-12"])
    used: int
    cap: int


class PurchaseImportResult(Model):
    purchase: Purchase
    usage: CaptureUsage | None = Field(default=None, description="Only for photo captures.")
    warnings: list[str] = Field(default=[], description="In Spanish, for the person reviewing.")


class PurchaseUnitQty(Model):
    qty: Qty
    unit_name: str


class ReorderLine(Model):
    ingredient_id: UUID
    name: str
    on_hand: Qty
    min_qty: Qty
    max_qty: Qty | None = None
    suggested_qty: Qty = Field(description="In the base unit: up to the maximum.")
    suggested_purchase: PurchaseUnitQty | None = Field(
        default=None, description="Rounded up to whole units."
    )
    last_unit_price: UnitPrice | None = None
    estimated_cost: Cents | None = None


class ReorderGroup(Model):
    supplier_id: UUID | None = Field(
        default=None, description="None = ingredients with no usual supplier."
    )
    supplier_name: str | None = None
    lines: list[ReorderLine]
    estimated_total: Cents | None = None
    share_text_es: str = Field(description="Ready to paste into a message to the supplier.")


class ReorderSuggestions(Model):
    location_id: UUID
    generated_at: AwareDatetime
    groups: list[ReorderGroup]
