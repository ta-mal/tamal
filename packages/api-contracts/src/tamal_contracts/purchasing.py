"""Suppliers, purchases and the suggested order list.

A purchase starts as a draft (typed, read from a CFDI XML, or read from a photo) and a person
confirms it. Only a confirmed purchase moves stock and prices.

Draft: Arturo owns this half of the contract.
"""

import datetime as dt
from enum import StrEnum
from typing import Self
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from tamal_contracts.common import (
    BaseUnit,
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
from tamal_contracts.pos import PaymentMethod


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
    # Since v0.86.0 (#202). In a draft these are what we would do with the line; a person decides.
    ingredient_name: str | None = None
    base_unit: BaseUnit | None = Field(default=None, description="The ingredient's.")
    qty_per_unit: Qty | None = Field(
        default=None,
        description="What one `unit` holds, in the ingredient's base unit (a 10 kg box = 10000). "
        "Null = it has to be asked.",
    )
    last_unit_cost: UnitPrice | None = Field(
        default=None, description="A draft's: the ingredient's cost now, per base unit."
    )
    expense_category_id: UUID | None = Field(
        default=None,
        description="Not an ingredient: saved (in a draft, to be saved) as an expense.",
    )
    expense_category_name: str | None = None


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


class CostAfterCancel(Model):
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    unit_cost: UnitPrice | None = Field(description="Per base unit. Null = it has no other cost.")


class CancelledExpense(Model):
    category_name: str
    amount: NonNegativeCents = Field(description="As it is now, edits included.")


class CancelPreview(Model):
    """What `POST /v1/purchases/{id}/reverse` would change, to say it before doing it."""

    costs: list[CostAfterCancel] = Field(description="Only the ingredients whose cost changes.")
    below_zero: list[str] = Field(description="Ingredients whose stock would go below zero.")
    stock_stays: list[str] = Field(
        default=[], description="Ingredients counted since: their stock does not change."
    )
    expenses: list[CancelledExpense] | None = Field(
        default=None,
        description="The expenses it made that are still there. Null = without `finance.read`.",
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
    folio: str | None = Field(default=None, description="The invoice's own number, e.g. A-1042.")
    cancel: CancelPreview | None = Field(
        default=None, description="Only `GET /v1/purchases/{id}` of a confirmed purchase."
    )


class PurchasedGood(Model):
    ingredient_id: UUID
    qty: Qty = Field(description="Of all its lines, in the ingredient's base unit.")


class PurchaseSummary(Model):
    id: UUID
    location_id: UUID
    supplier_name: str | None = None
    status: PurchaseStatus
    capture: CaptureMethod
    document_date: dt.date
    total: NonNegativeCents
    unmatched_lines: int
    folio: str | None = None
    ingredient_names: list[str] = Field(
        default=[], description="To name and find a purchase with no supplier."
    )
    goods: list[PurchasedGood] = Field(
        default=[], description="What it brings in, to see that the same goods are not saved twice."
    )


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


class PurchaseLineDecision(Model):
    """What a line of a draft is: an ingredient, an expense, or (neither) something left out, which
    counts in the total and nowhere else."""

    line_id: UUID
    ingredient_id: UUID | None = None
    qty_per_unit: Qty | None = Field(
        default=None,
        description="What one `unit` of the line holds, in the ingredient's base unit. Needed when "
        "the unit is not one of the ingredient's.",
    )
    expense_category_id: UUID | None = None

    @model_validator(mode="after")
    def _one_kind(self) -> Self:
        if self.ingredient_id is not None and self.expense_category_id is not None:
            raise ValueError("a line is an ingredient or an expense, not both")
        if self.qty_per_unit is not None and self.ingredient_id is None:
            raise ValueError("qty_per_unit goes with ingredient_id")
        return self


class PurchaseConfirm(Model):
    """Everything the person decided, saved in one step and learned for the supplier's next one."""

    lines: list[PurchaseLineDecision] = Field(
        min_length=1, max_length=500, description="Every line of the draft, once."
    )
    payment_method: PaymentMethod | None = Field(
        default=None, description="How it was paid. Needed when a line is an expense."
    )
    location_id: UUID | None = Field(
        default=None,
        description="Where the person reviewed it. A draft uploaded again at another location "
        "moves there; then this answers 409 and saves nothing.",
    )
    same_goods: list[UUID] = Field(
        default=[],
        max_length=100,
        description="Purchases typed by hand that brought these same goods: cancelled in the same "
        "step, or nothing is saved. 409 when the invoice was already saved and one still stands.",
    )


class CaptureUsage(Model):
    """Photo captures used this month against the plan's cap."""

    period: str = Field(pattern=r"^[0-9]{4}-[0-9]{2}$", examples=["2026-12"])
    used: int
    cap: int


class PurchaseImportResult(Model):
    purchase: Purchase
    already_saved: bool = Field(
        default=False,
        description="This invoice was already saved: `purchase` is that one and nothing was made.",
    )
    last_payment_method: PaymentMethod | None = Field(
        default=None, description="Of the last invoice with an expense, to preselect it."
    )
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
