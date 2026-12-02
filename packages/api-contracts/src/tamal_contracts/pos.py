"""The documents a POS device writes: orders, checks, payments, cash shifts.

A device owns nothing exclusively: two devices can touch the same order, and a device can be
offline for hours. So these documents are built to be merged (docs/tamal/03-api-contract.md
section 5):
- Lines, payments, events and cash movements are added by id and never removed.
- A void, a reversal or a correction is a new fact attached to the old one, not a deletion.
- Every fact says who did it (`by`), who authorized it (`authorized_by`) and when.
Amounts are computed by the rules in `tamal_contracts.money`, on the device and again on the
server.
"""

import datetime as dt
from enum import StrEnum
from typing import Self
from uuid import UUID

from pydantic import AwareDatetime, Field, JsonValue, model_validator

from tamal_contracts.common import (
    Cents,
    Code,
    Model,
    NonNegativeCents,
    Note,
    Pct,
    PositiveCents,
    Qty,
    Rate,
)


class OrderChannel(StrEnum):
    dine_in = "dine_in"
    takeout = "takeout"
    counter = "counter"  # quick sale with no table (bakery, bar)
    delivery = "delivery"


class OrderStatus(StrEnum):
    open = "open"
    closed = "closed"  # fully paid
    cancelled = "cancelled"


class SplitMode(StrEnum):
    none = "none"  # one check
    by_item = "by_item"  # each line belongs to a check
    equal = "equal"  # the order total is divided in N equal checks


class DiscountKind(StrEnum):
    percent = "percent"
    amount = "amount"
    courtesy = "courtesy"  # free: a 100 % discount with a mandatory reason


class PaymentMethod(StrEnum):
    cash = "cash"
    card = "card"  # charged on the bank's terminal; we record it
    transfer = "transfer"
    voucher = "voucher"
    other = "other"


class CheckStatus(StrEnum):
    open = "open"
    paid = "paid"


class FiscalStatus(StrEnum):
    none = "none"
    requested = "requested"
    stamped = "stamped"
    in_global = "in_global"


class Discount(Model):
    """On one line or on the whole order. Per-check discounts are line discounts on its lines."""

    kind: DiscountKind
    percent: Pct | None = Field(
        default=None, description="Only for kind = percent. 0 < percent <= 100."
    )
    amount: PositiveCents | None = Field(default=None, description="Only for kind = amount.")
    reason_code: Code
    note: Note | None = None
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None

    @model_validator(mode="after")
    def _value_matches_kind(self) -> Self:
        if self.kind is DiscountKind.percent:
            if self.percent is None or self.amount is not None:
                raise ValueError("a percent discount needs `percent` and no `amount`")
            if not 0 < self.percent <= 100:
                raise ValueError("percent must be above 0 and at most 100")
        elif self.kind is DiscountKind.amount:
            if self.amount is None or self.percent is not None:
                raise ValueError("an amount discount needs `amount` and no `percent`")
        elif self.percent is not None or self.amount is not None:
            raise ValueError("a courtesy carries neither `percent` nor `amount`")
        return self


class LineModifier(Model):
    """A chosen option, copied onto the line so the sale survives later menu edits."""

    group_id: UUID
    option_id: UUID
    name: str
    price_delta: Cents = 0
    qty: int = Field(default=1, ge=1)


class LineVoid(Model):
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    reason_code: Code
    note: Note | None = None
    was_prepared: bool = Field(
        description="True: the kitchen already made it, so inventory counts it as waste."
    )


class LineAmounts(Model):
    gross: NonNegativeCents = Field(description="qty x (price + modifiers), with IVA.")
    discount: NonNegativeCents = Field(description="Line discount + its share of the order's.")
    net: NonNegativeCents = Field(description="gross - discount, with IVA. 0 when voided.")
    tax: NonNegativeCents = Field(description="The IVA inside `net`.")


class OrderLine(Model):
    id: UUID
    menu_item_id: UUID
    name: str = Field(description="The item's name when it was sold.")
    qty: Qty = Field(description="Above 0. Decimal for items sold by weight.")
    price: NonNegativeCents = Field(description="With IVA, without modifiers.")
    tax_rate: Rate
    modifiers: list[LineModifier] = []
    note: Note | None = None
    seat: int | None = Field(default=None, ge=1)
    check_id: UUID
    station_id: UUID | None = None
    created_at: AwareDatetime
    created_by: UUID
    device_id: UUID
    sent_at: AwareDatetime | None = Field(
        default=None, description="When it was sent to its station."
    )
    void: LineVoid | None = None
    discount: Discount | None = None
    amounts: LineAmounts

    @model_validator(mode="after")
    def _positive_qty(self) -> Self:
        if self.qty <= 0:
            raise ValueError("qty must be above 0; to remove a line, void it")
        return self


class Totals(Model):
    subtotal: NonNegativeCents = Field(description="total - tax: the amount without IVA.")
    discount: NonNegativeCents
    tax: NonNegativeCents
    total: NonNegativeCents = Field(description="What the customer owes, with IVA, without tip.")
    tip: NonNegativeCents = Field(description="Sum of the tips of its payments. Not a sale.")
    paid: NonNegativeCents = Field(description="Sum of its payments, without tips.")
    due: Cents = Field(description="total - paid.")


class EqualPart(Model):
    part: int = Field(ge=1)
    parts: int = Field(ge=2)

    @model_validator(mode="after")
    def _part_in_range(self) -> Self:
        if self.part > self.parts:
            raise ValueError("part cannot be above parts")
        return self


class Check(Model):
    """One bill. Every order has at least one."""

    id: UUID
    seq: int = Field(ge=1, description="1, 2, 3... as printed: 'Cuenta 2'.")
    label: str | None = None
    equal_part: EqualPart | None = Field(
        default=None, description="Only when the order is split equal."
    )
    status: CheckStatus
    fiscal_status: FiscalStatus = FiscalStatus.none
    totals: Totals


class PaymentReversal(Model):
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    reason_code: Code
    note: Note | None = None


class Payment(Model):
    """Money received for one check. Never edited: a mistake is fixed with a reversal."""

    id: UUID
    check_id: UUID
    shift_id: UUID
    method: PaymentMethod
    amount: PositiveCents = Field(description="Applied to the check. Does not include the tip.")
    tip: NonNegativeCents = 0
    tendered: PositiveCents | None = Field(
        default=None, description="Cash handed over (amount + tip + change)."
    )
    change: NonNegativeCents | None = None
    reference: str | None = Field(
        default=None, max_length=40, description="Card last digits, transfer ref."
    )
    created_at: AwareDatetime
    created_by: UUID
    device_id: UUID
    reversal: PaymentReversal | None = None

    @model_validator(mode="after")
    def _cash_adds_up(self) -> Self:
        if self.tendered is not None:
            change = self.change or 0
            if self.tendered != self.amount + self.tip + change:
                raise ValueError("tendered must equal amount + tip + change")
        return self


class OrderEventKind(StrEnum):
    opened = "opened"
    sent = "sent"
    table_changed = "table_changed"
    waiter_changed = "waiter_changed"
    split_changed = "split_changed"
    merged_in = "merged_in"  # another order was merged into this one
    merged_out = "merged_out"  # this order was merged into another and is now empty
    precheck_printed = "precheck_printed"
    closed = "closed"
    receipt_printed = "receipt_printed"
    reopened = "reopened"
    cancelled = "cancelled"


class OrderEvent(Model):
    """The trail of an order. Append-only."""

    id: UUID
    kind: OrderEventKind
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    device_id: UUID
    reason_code: Code | None = None
    note: Note | None = None
    data: dict[str, JsonValue] = {}


class SyncFlag(StrEnum):
    """Something a manager should look at. A flag never blocks a sale that already happened."""

    totals_mismatch = "totals_mismatch"  # device and server computed different amounts
    unknown_menu_item = "unknown_menu_item"
    unknown_staff = "unknown_staff"
    permission_missing = "permission_missing"  # done without the permission or an authorizer
    business_date_adjusted = "business_date_adjusted"
    shift_closed = "shift_closed"  # a payment arrived for a shift that was already closed
    clock_skew = "clock_skew"  # the device clock is far from the server's


class Order(Model):
    id: UUID
    location_id: UUID
    business_date: dt.date
    folio: str = Field(
        min_length=1,
        max_length=20,
        description="Human number, issued by the device: its prefix + a counter ('A-0042').",
    )
    channel: OrderChannel
    table_id: UUID | None = None
    table_label: str | None = None
    guests: int | None = Field(default=None, ge=1)
    status: OrderStatus
    split_mode: SplitMode = SplitMode.none
    reopen_count: int = Field(default=0, ge=0)
    opened_at: AwareDatetime
    opened_by: UUID
    assigned_to: UUID = Field(description="The waiter the order belongs to now.")
    device_id: UUID = Field(description="The device that opened it.")
    closed_at: AwareDatetime | None = None
    cancelled_at: AwareDatetime | None = None
    merged_into_order_id: UUID | None = None
    note: Note | None = None
    discount: Discount | None = None
    lines: list[OrderLine] = []
    checks: list[Check] = Field(min_length=1)
    payments: list[Payment] = []
    events: list[OrderEvent] = []
    totals: Totals
    updated_at: AwareDatetime = Field(description="Device clock at the last local change.")
    flags: list[SyncFlag] = Field(default=[], description="Set by the server; ignored on push.")

    @model_validator(mode="after")
    def _references_are_local(self) -> Self:
        check_ids = {c.id for c in self.checks}
        if len(check_ids) != len(self.checks):
            raise ValueError("duplicate check id")
        if len({c.seq for c in self.checks}) != len(self.checks):
            raise ValueError("two checks share a `seq`; each check of an order needs its own")
        for line in self.lines:
            if line.check_id not in check_ids:
                raise ValueError(f"line {line.id} points at a check that is not in the order")
        for payment in self.payments:
            if payment.check_id not in check_ids:
                raise ValueError(f"payment {payment.id} points at a check that is not in the order")
        if self.split_mode is SplitMode.equal:
            if any(c.equal_part is None for c in self.checks):
                raise ValueError("every check of an equal split needs `equal_part`")
            # The money rules divide by the number of checks, in `seq` order (money rule 10).
            n = len(self.checks)
            ordered = sorted(self.checks, key=lambda c: c.seq)
            numbering = [(c.equal_part.part, c.equal_part.parts) for c in ordered if c.equal_part]
            if numbering != [(i, n) for i in range(1, n + 1)]:
                raise ValueError(
                    "an equal split in N parts has N checks numbered 1..N of N in `seq` order"
                )
        elif any(c.equal_part is not None for c in self.checks):
            raise ValueError("`equal_part` is only for split_mode = equal")
        return self


class OrderSummary(Model):
    """One row of the back-office order list."""

    id: UUID
    location_id: UUID
    business_date: dt.date
    folio: str
    channel: OrderChannel
    table_label: str | None = None
    status: OrderStatus
    assigned_to: UUID
    opened_at: AwareDatetime
    closed_at: AwareDatetime | None = None
    total: NonNegativeCents
    tip: NonNegativeCents
    voided_lines: int
    has_discount: bool
    reopen_count: int
    flags: list[SyncFlag] = []


# Cash shifts ---------------------------------------------------------------------------------


class ShiftStatus(StrEnum):
    open = "open"
    closed = "closed"


class DenominationCount(Model):
    denomination: PositiveCents = Field(description="50000 = a $500 bill.", examples=[50000])
    count: int = Field(ge=0)


class ShiftClose(Model):
    at: AwareDatetime
    by: UUID
    counted: list[DenominationCount] = []
    counted_cash: NonNegativeCents
    expected_cash: Cents = Field(description="As the device computed it; the server recomputes.")
    difference: Cents = Field(description="counted_cash - expected_cash.")
    note: Note | None = None


class Shift(Model):
    """One cashier's drawer from opening to count ('corte de caja')."""

    id: UUID
    location_id: UUID
    device_id: UUID
    business_date: dt.date
    opened_at: AwareDatetime
    opened_by: UUID
    opening_float: NonNegativeCents
    status: ShiftStatus
    close: ShiftClose | None = None
    updated_at: AwareDatetime
    flags: list[SyncFlag] = []

    @model_validator(mode="after")
    def _closed_has_close(self) -> Self:
        if (self.status is ShiftStatus.closed) != (self.close is not None):
            raise ValueError("a closed shift carries `close`, an open one does not")
        return self


class CashMovementKind(StrEnum):
    cash_in = "cash_in"
    cash_out = "cash_out"  # paying something from the drawer
    withdrawal = "withdrawal"  # moving cash to the safe or the bank
    correction = "correction"  # fixes an earlier movement; points at it


class CashMovement(Model):
    """Cash that enters or leaves the drawer outside a sale. Append-only."""

    id: UUID
    shift_id: UUID
    kind: CashMovementKind
    amount: Cents = Field(
        description="Always positive, except a correction: its signed effect on the drawer."
    )
    reason_code: Code
    note: Note | None = None
    expense_category_id: UUID | None = Field(
        default=None, description="Makes a cash-out an expense."
    )
    corrects_id: UUID | None = None
    created_at: AwareDatetime
    created_by: UUID
    authorized_by: UUID | None = None
    device_id: UUID

    @model_validator(mode="after")
    def _shape_by_kind(self) -> Self:
        if self.kind is CashMovementKind.correction:
            if self.corrects_id is None or self.amount == 0:
                raise ValueError("a correction needs `corrects_id` and a non-zero amount")
        elif self.corrects_id is not None or self.amount <= 0:
            raise ValueError("amount must be above 0 and `corrects_id` is only for corrections")
        return self


class MethodTotal(Model):
    method: PaymentMethod
    count: int
    amount: NonNegativeCents
    tips: NonNegativeCents


class ShiftReport(Model):
    """What prints at the end of a shift, computed by the server from what was synced."""

    shift: Shift
    cashier_name: str
    orders_closed: int
    orders_cancelled: int
    orders_reopened: int
    net_sales: NonNegativeCents = Field(description="With IVA, after discounts, without tips.")
    tax: NonNegativeCents
    tips: NonNegativeCents
    discounts: NonNegativeCents
    courtesies: NonNegativeCents
    voids_count: int
    voids_amount: NonNegativeCents
    by_method: list[MethodTotal]
    cash_movements: list[CashMovement]
    expected_cash: Cents = Field(
        description="opening float + cash payments (amount + tip) + cash in - cash out "
        "- withdrawals + corrections."
    )
    counted_cash: NonNegativeCents | None = None
    difference: Cents | None = None
