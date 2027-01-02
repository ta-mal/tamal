"""Costing per dish, expenses, payroll, the income statement, reports and alerts.

The point of all of it: real profit (sales - cost of goods - expenses - payroll), not gross
margin. Every figure is computed in the database, in centavos; nothing here is typed by an LLM.

Draft: Arturo owns this half of the contract.
"""

import datetime as dt
from decimal import Decimal
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, JsonValue, field_validator

from tamal_contracts.common import (
    AlertLevel,
    BaseUnit,
    Cents,
    CountOrZero,
    Model,
    Name,
    NonNegativeCents,
    Note,
    PaletteColor,
    Pct,
    PositiveCents,
    Qty,
    Text,
    UnitPrice,
)
from tamal_contracts.pos import PaymentMethod, VoidItem

# Costing -------------------------------------------------------------------------------------


class CostConfidence(StrEnum):
    confirmed = "confirmed"
    estimated = "estimated"  # a price is old or guessed
    missing = "missing"  # no recipe, or an ingredient with no price


TargetSource = Literal["dish", "category", "restaurant"]
# dish: its own target; category: its menu category's; restaurant: the tenant setting (32 unset)


class DishCost(Model):
    menu_item_id: UUID
    name: str
    category_id: UUID | None = Field(
        default=None, description="None for a dish with no category (since v0.40.0)."
    )
    price: NonNegativeCents = Field(description="Menu price, with IVA.")
    price_net: NonNegativeCents = Field(description="Without IVA.")
    cost: NonNegativeCents | None = Field(
        default=None, description="Per portion. None when missing."
    )
    food_cost_pct: Pct | None = Field(default=None, description="cost / price_net.")
    margin: Cents | None = Field(default=None, description="price_net - cost.")
    margin_after_card_fee: Cents | None = None
    target_food_cost_pct: Pct = Field(
        description="The dish's effective target: its own, else its category's, else the "
        "restaurant's (since v0.83.0, #1236)."
    )
    target_source: TargetSource = Field(
        description="Where `target_food_cost_pct` comes from (since v0.83.0, #1236)."
    )
    over_target: bool
    suggested_price: NonNegativeCents | None = Field(
        default=None,
        description="With IVA: the price that hits the target, rounded to a friendly number.",
    )
    confidence: CostConfidence


class CostComponent(Model):
    ingredient_id: UUID
    name: str
    qty_base: Qty
    base_unit: BaseUnit
    unit_cost: UnitPrice | None = None
    cost: NonNegativeCents | None = None
    share_pct: Pct | None = Field(default=None, description="Of the dish's cost.")
    price_changed_on: dt.date | None = None
    is_prepared: bool = False


class DishCostDetail(DishCost):
    recipe_id: UUID | None = None
    as_of: dt.date
    components: list[CostComponent]


class PriceSource(StrEnum):
    purchase = "purchase"
    cfdi = "cfdi"
    photo = "photo"
    manual = "manual"
    import_ = "import"


class IngredientPricePoint(Model):
    effective_from: dt.date
    unit_price: UnitPrice = Field(description="Pesos per base unit, without IVA.")
    source: PriceSource
    supplier_id: UUID | None = None
    supplier_name: str | None = None
    purchase_id: UUID | None = None
    change_pct: Pct | None = Field(default=None, description="Against the point before it.")


# Expenses and payroll --------------------------------------------------------------------------


class ExpenseKind(StrEnum):
    fixed = "fixed"  # rent, utilities
    variable = "variable"  # repairs, supplies


class ExpenseCategory(Model):
    id: UUID
    name: Name
    kind: ExpenseKind
    is_active: bool = True
    color: PaletteColor
    version: int


class ExpenseCategoryCreate(Model):
    name: Name
    kind: ExpenseKind = ExpenseKind.variable
    color: PaletteColor | None = Field(
        default=None,
        description="None: the first color no category uses; with the ten used, the least used.",
    )


class ExpenseCategoryUpdate(Model):
    name: Name | None = None
    kind: ExpenseKind | None = None
    is_active: bool | None = None
    color: PaletteColor | None = None
    version: int | None = None


class Expense(Model):
    id: UUID
    location_id: UUID
    category_id: UUID
    amount: PositiveCents
    business_date: dt.date
    payment_method: PaymentMethod
    description: Note | None = None
    supplier_id: UUID | None = None
    receipt_file_id: UUID | None = None
    cash_movement_id: UUID | None = Field(
        default=None, description="Set when it was paid from a POS drawer."
    )
    created_by: UUID
    created_at: AwareDatetime
    version: int


class ExpenseCreate(Model):
    location_id: UUID
    category_id: UUID
    amount: PositiveCents
    business_date: dt.date | None = Field(default=None, description="None = today at the location.")
    payment_method: PaymentMethod
    description: Note | None = None
    supplier_id: UUID | None = None
    receipt_file_id: UUID | None = None


class ExpenseUpdate(Model):
    category_id: UUID | None = None
    amount: PositiveCents | None = None
    business_date: dt.date | None = None
    payment_method: PaymentMethod | None = None
    description: Note | None = None
    supplier_id: UUID | None = None
    receipt_file_id: UUID | None = None
    version: int | None = None


class RecurringPeriod(StrEnum):
    weekly = "weekly"
    biweekly = "biweekly"
    monthly = "monthly"


class Proration(StrEnum):
    open_days = "open_days"  # spread over the days the location opens
    calendar_days = "calendar_days"


class RecurringExpense(Model):
    """A fixed cost entered once and spread over its days."""

    id: UUID
    location_id: UUID
    category_id: UUID
    name: Name
    amount: PositiveCents = Field(description="Per period.")
    period: RecurringPeriod
    proration: Proration
    starts_on: dt.date
    ends_on: dt.date | None = None
    version: int


class RecurringExpenseCreate(Model):
    location_id: UUID
    category_id: UUID
    name: Name
    amount: PositiveCents
    period: RecurringPeriod = RecurringPeriod.monthly
    proration: Proration = Proration.open_days
    starts_on: dt.date
    ends_on: dt.date | None = None


class RecurringExpenseUpdate(Model):
    """Changing the amount closes this one at `applies_from` and starts a new one."""

    name: Name | None = None
    category_id: UUID | None = None
    amount: PositiveCents | None = None
    applies_from: dt.date | None = None
    ends_on: dt.date | None = None
    version: int | None = None


class PayrollArea(StrEnum):
    kitchen = "kitchen"
    floor = "floor"
    bar = "bar"
    admin = "admin"


class PayrollEntry(Model):
    """Payroll as an amount. Tamal does not calculate payroll."""

    id: UUID
    location_id: UUID
    period_start: dt.date
    period_end: dt.date
    amount: PositiveCents
    area: PayrollArea | None = None
    note: Note | None = None
    version: int


class PayrollEntryCreate(Model):
    location_id: UUID
    period_start: dt.date
    period_end: dt.date
    amount: PositiveCents
    area: PayrollArea | None = None
    note: Note | None = None


class PayrollEntryUpdate(Model):
    period_start: dt.date | None = None
    period_end: dt.date | None = None
    amount: PositiveCents | None = None
    area: PayrollArea | None = None
    note: Note | None = None
    version: int | None = None


# Card terminals ---------------------------------------------------------------------------------


def _fee(pct: Decimal | None) -> Decimal | None:
    if pct is not None and not 0 <= pct <= 100:
        raise ValueError("a percentage from 0 to 100")
    return pct


class CardTerminal(Model):
    """A card terminal of a branch and what its bank keeps. One percentage, credit or debit."""

    id: UUID
    location_id: UUID
    name: Name
    fee_pct: Pct = Field(description="What this terminal's bank keeps of each payment, before IVA.")
    starts_on: dt.date
    ends_on: dt.date | None = Field(default=None, description="The last day it was used.")
    version: int


class CardTerminalCreate(Model):
    location_id: UUID
    name: Name
    fee_pct: Pct
    starts_on: dt.date
    ends_on: dt.date | None = None

    _range = field_validator("fee_pct")(_fee)


class CardTerminalUpdate(Model):
    """A new percentage or new days also change past days, as `card_fee_pct` does."""

    name: Name | None = None
    fee_pct: Pct | None = None
    starts_on: dt.date | None = None
    ends_on: dt.date | None = None
    version: int | None = None

    _range = field_validator("fee_pct")(_fee)


class CardTerminalFee(Model):
    """What the cards charged on one terminal in a period, and what it keeps."""

    terminal_id: UUID | None = Field(
        description="None = no terminal: none, or two or more, in use that day."
    )
    name: str | None
    fee_pct: Pct = Field(description="The terminal's; with no terminal, the general card_fee_pct.")
    charged: NonNegativeCents = Field(description="Card payments, tips included.")
    fee: NonNegativeCents = Field(description="charged x fee_pct + IVA.")


# Income statement ------------------------------------------------------------------------------


class Granularity(StrEnum):
    day = "day"
    week = "week"
    month = "month"
    total = "total"


class CogsBasis(StrEnum):
    theoretical = "theoretical"  # what the recipes say was used
    actual = "actual"  # opening stock + purchases - closing stock (needs two counts)


class CategoryAmount(Model):
    category_id: UUID
    name: str
    amount: NonNegativeCents


class StatementQuality(Model):
    """How much to trust the numbers, said out loud."""

    cogs_basis: CogsBasis
    sales_without_recipe_pct: Pct = Field(description="Share of sales with no recipe behind them.")
    missing_es: list[str] = Field(
        default=[], description="'Falta la nómina del 1 al 7 de diciembre'."
    )


class StatementLines(Model):
    net_sales: NonNegativeCents = Field(description="Without IVA, after discounts.")
    cost_of_goods: NonNegativeCents
    gross_profit: Cents = Field(
        description="net_sales - cost_of_goods - waste_value - inventory_shortage. Exactly."
    )
    expenses_by_category: list[CategoryAmount]
    expenses: NonNegativeCents
    payroll: NonNegativeCents
    card_fees: NonNegativeCents
    card_fees_by_terminal: list[CardTerminalFee] = Field(
        description="card_fees by card terminal, the parts add up to it exactly. Empty with no "
        "card payments."
    )
    net_profit: Cents = Field(description="gross_profit - expenses - payroll - card_fees. Exactly.")
    net_margin_pct: Pct | None = None
    waste_value: NonNegativeCents = Field(
        description="Food thrown away, a dish voided after it was cooked included. A cost of "
        "sales, its own line: it is not in cost_of_goods, and gross_profit subtracts both."
    )
    inventory_shortage: Cents = Field(
        description="What the stock counts found missing, at cost; negative when they found more. "
        "A cost of sales on its own line: gross_profit subtracts it. Waste is not in it."
    )
    # Memo lines: informative, not part of the sum.
    tips: NonNegativeCents
    discounts: NonNegativeCents


class StatementPeriod(Model):
    start: dt.date
    end: dt.date
    lines: StatementLines
    quality: StatementQuality


class IncomeStatement(Model):
    location_id: UUID | None = Field(
        default=None, description="None = every location the user can see."
    )
    start: dt.date
    end: dt.date
    granularity: Granularity
    periods: list[StatementPeriod]
    total: StatementPeriod
    data_since: dt.date | None = Field(
        default=None,
        description="Business day of the location's first sale (imported ones too), or of its "
        "first expense or payroll when it never sold; it may be before `start`. With several "
        "locations, of the last one to start by `end`: one that starts later is left out. "
        "None = none had started by `end`.",
    )


# Sales goals ------------------------------------------------------------------------------------


class SalesGoalDay(Model):
    weekday: int = Field(strict=True, ge=1, le=7, description="1 = Monday ... 7 = Sunday.")
    amount: PositiveCents = Field(description="The day's sales goal, without IVA.")


class SalesGoalWeek(Model):
    """A branch's goals by weekday. A weekday that is not listed has no goal."""

    location_id: UUID
    goals: list[SalesGoalDay]


class SalesGoalWeekPut(Model):
    """The whole week: a weekday left out loses its goal; an empty list clears the branch."""

    goals: list[SalesGoalDay] = Field(max_length=7)

    @field_validator("goals")
    @classmethod
    def _one_per_weekday(cls, goals: list[SalesGoalDay]) -> list[SalesGoalDay]:
        if len({g.weekday for g in goals}) != len(goals):
            raise ValueError("a weekday appears more than once")
        return goals


# Reports ---------------------------------------------------------------------------------------


class Metric(Model):
    value: Cents
    previous: Cents | None = Field(default=None, description="Same span, one period earlier.")
    change_pct: Pct | None = None


class PctMetric(Model):
    value: Pct | None
    previous: Pct | None = None


class CountMetric(Model):
    value: int
    previous: int | None = None


class ItemPerformance(Model):
    menu_item_id: UUID
    name: str
    units: Qty
    net_sales: NonNegativeCents
    margin: Cents | None = None
    food_cost_pct: Pct | None = None


class DetectedLosses(Model):
    """The 'pays for itself' number."""

    variance_over_tolerance: NonNegativeCents
    waste: NonNegativeCents
    price_increases_caught: NonNegativeCents
    total: NonNegativeCents
    has_count: bool = Field(description="False: no closed count in the period, so no variance.")


class LossLine(Model):
    """An ingredient, its branches added together."""

    ingredient_id: UUID
    name: Name
    base_unit: BaseUnit
    qty: Qty = Field(description="In the base unit: missing (what was found again off) or wasted.")
    times: int = Field(description="In how many counts, or in how many waste entries.")
    value: NonNegativeCents


class PriceRiseLine(Model):
    """A purchase that raised an ingredient's cost 20 % or more."""

    ingredient_id: UUID
    name: Name
    base_unit: BaseUnit
    purchase_id: UUID
    document_date: dt.date
    old_unit_cost: UnitPrice = Field(description="The ingredient's cost just before it.")
    new_unit_cost: UnitPrice
    qty: Qty = Field(description="Bought and paid, in the base unit.")
    counted_elsewhere_qty: Qty = Field(
        description="Of `qty`, what was missing in a count or wasted since: in the other parts "
        "already, so not in `value`."
    )
    value: NonNegativeCents = Field(
        description="What was paid over the old cost for `qty` - `counted_elsewhere_qty`."
    )


class LossPart(Model):
    value: NonNegativeCents = Field(description="The sum of its lines.")
    lines: list[LossLine]


class PriceRisePart(Model):
    value: NonNegativeCents = Field(description="The sum of its lines.")
    lines: list[PriceRiseLine]


class LossReport(Model):
    """Money lost between two days, each peso once (contract section 4). Most money first."""

    location_id: UUID | None
    start: dt.date
    end: dt.date
    counted_location_ids: list[UUID] = Field(description="Closed a count in these days.")
    uncounted_location_ids: list[UUID] = Field(
        description="Did not: what is missing there is not known, so the total is not complete."
    )
    total: NonNegativeCents | None = Field(
        description="The sum of the three parts; null while no location has a count."
    )
    shortage: LossPart | None = Field(description="Null while no location has a count.")
    waste: LossPart = Field(description="The income statement's `waste_value` of the same days.")
    price_rises: PriceRisePart


class Dashboard(Model):
    location_id: UUID | None
    start: dt.date
    end: dt.date
    net_sales: Metric
    cost_of_goods: Metric
    gross_margin_pct: PctMetric = Field(
        description="The statement's gross_profit (waste subtracted) over its net_sales."
    )
    net_profit: Metric
    tickets: CountMetric
    average_ticket: Metric
    top_items: list[ItemPerformance]
    bottom_items: list[ItemPerformance]
    open_alerts: int
    detected_losses: DetectedLosses | None = Field(
        default=None, description="Always null: the money lost is in `GET /v1/reports/losses`."
    )
    quality: StatementQuality


class SalesGroupBy(StrEnum):
    day = "day"
    hour = "hour"
    item = "item"
    category = "category"
    staff = "staff"
    payment_method = "payment_method"
    channel = "channel"


class SalesRow(Model):
    key: str = Field(description="For day, the business date (`2026-12-27`), as `label`.")
    label: str
    units: Qty | None = Field(
        default=None,
        description="For item with item_refunds_by_date=true, paid units sold in the requested "
        "business dates less returns of those units within the same dates. Returns of earlier "
        "sales affect dish_refunds only. By default item keeps the tablet ranking.",
    )
    tickets: int | None = Field(
        default=None,
        description="For payment_method, a closed bill counts once in each method that one of its "
        "standing payments names (not reversed, no QR in review), even when a late discount leaves "
        "that payment no sale, and once in the total. `unpaid` counts the bills with a balance "
        "and the $0 bills (a courtesy) that no standing payment names.",
    )
    net_sales: NonNegativeCents
    discounts: NonNegativeCents
    voids_count: int
    voids_amount: NonNegativeCents
    tips: NonNegativeCents | None = None
    walkouts_count: int | None = Field(
        default=None,
        ge=0,
        description='Since TM-1994 (#1994, proposed, recommended default "fuga-gerente"): only '
        "on the total of a POS day's sales (`group_by` `hour`, `staff`, `payment_method`, `item` "
        "or `day`) and on each `day` row (that day's): the closed bills a guest left without "
        "paying (`walked_out`). Null elsewhere.",
    )
    walkouts_amount: NonNegativeCents | None = Field(
        default=None,
        description="Since TM-1994: what those bills still owe; never in `net_sales` (by "
        "`item`, it comes off each of their dishes' money in proportion). Null elsewhere.",
    )
    dish_refunds: NonNegativeCents | None = Field(
        default=None,
        description="Dish refunds in centavos, excluding returned tips. For day, hour, staff, "
        "payment_method and item with item_refunds_by_date=true, each row and the total "
        "keep sales in net_sales and refunds on their own business date here (bills up to "
        "7 days older). Here `net_sales - dish_refunds` is the corte's "
        '"Venta neta (con IVA)". By default item keeps the tablet ranking. Only the total '
        "carries accepted refunds of those bills and rows already exclude them. "
        "Null in every other grouping.",
    )


class SalesReport(Model):
    location_id: UUID | None
    start: dt.date
    end: dt.date
    group_by: SalesGroupBy
    rows: list[SalesRow]
    total: SalesRow


VOIDS_REPORT_LIST_MAX = 200
"""The most voids one `VoidsReport` lists; the rest are counted in `items_omitted`."""


class DayVoid(VoidItem):
    """One void of a business day (since #1970, proposed, recommended default
    "anulaciones-del-dia"; waiter loop r90): the corte's row (`VoidItem`) plus where it was."""

    table_label: Text | None = Field(
        default=None, description="The bill's table when it had one ('Mesa 2'), else null."
    )


class VoidsReport(Model):
    """`GET /v1/reports/voids` (since #1970, proposed): every dish taken off after a
    station got it on the bills of business days `start` to `end`, open bills too, with who took
    it off, who allowed it and why, so a manager answers "who voided what, who approved it" after
    the bill is paid. Worked out from the bills' set-once voids (`tamal_pos_core.day_voids`)."""

    location_id: UUID
    start: dt.date
    end: dt.date
    count: CountOrZero = Field(description="Every void of the days, listed or not.")
    amount: NonNegativeCents = Field(description="What they were worth (the gross), capped.")
    items: list[DayVoid] = Field(
        description=f"Oldest first, at most {VOIDS_REPORT_LIST_MAX}: the most recent are kept."
    )
    items_omitted: CountOrZero = Field(description="The voids left out of `items`.")
    staff_names: dict[UUID, str] = Field(
        description="The name of each person `items` names (`by`, `authorized_by`)."
    )


# Alerts ----------------------------------------------------------------------------------------


class AlertKind(StrEnum):
    low_stock = "low_stock"
    price_increase = "price_increase"
    inventory_variance = "inventory_variance"
    margin_breach = "margin_breach"
    # #1998 (proposed, "falta-motivo"): a closed drawer whose count differs from what it should hold
    cash_difference = "cash_difference"


class AlertSeverity(StrEnum):
    info = "info"
    warning = "warning"
    urgent = "urgent"


class AlertStatus(StrEnum):
    open = "open"
    acknowledged = "acknowledged"
    resolved = "resolved"  # the condition went away by itself


class AlertSubjectKind(StrEnum):
    ingredient = "ingredient"
    menu_item = "menu_item"
    stock_count = "count"
    shift = "shift"  # #1998: a `cash_difference`'s cash shift


class Alert(Model):
    """One problem, not one notification: an alert is updated while its condition lasts."""

    id: UUID
    location_id: UUID | None
    kind: AlertKind
    severity: AlertSeverity
    status: AlertStatus
    title_es: str
    body_es: str
    subject_kind: AlertSubjectKind
    subject_id: UUID
    data: dict[str, JsonValue] = Field(
        default={},
        description="Figures behind the text, by kind (see docs/tamal/03-api-contract.md).",
    )
    level: AlertLevel | None = Field(
        default=None,
        description="How bad it is, higher is worse. Only to send back in `AlertAck.level`.",
    )
    first_seen_at: AwareDatetime
    last_seen_at: AwareDatetime
    acknowledged_by: UUID | None = None
    acknowledged_at: AwareDatetime | None = None


class AlertAck(Model):
    note: Note | None = None
    level: AlertLevel | None = Field(
        default=None,
        description="`Alert.level` of the alert on screen. If it is worse than that by now, it is "
        "left `open` and answered as it is.",
    )


# Files -----------------------------------------------------------------------------------------


class FilePurpose(StrEnum):
    purchase_photo = "purchase_photo"
    purchase_cfdi = "purchase_cfdi"
    expense_receipt = "expense_receipt"
    waste_photo = "waste_photo"


class StoredFile(Model):
    id: UUID
    purpose: FilePurpose
    mime: str
    size_bytes: int
    sha256: str
    url: str | None = Field(default=None, description="Short-lived signed link to download it.")
    created_at: AwareDatetime
