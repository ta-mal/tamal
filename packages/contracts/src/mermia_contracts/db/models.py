"""Row models of the public schema. GENERATED: do not edit.

Regenerate with `python -m mermia_contracts.tools.gen_db_models` after
`supabase db reset`. Source of truth: supabase/migrations.

generator_version: 1
migrations_sha256: ecfb6e6bc8a10609c7c3891dab5839a2edeb192eec0f363c1d2d85e14bf9517b
"""

import datetime as dt
from decimal import Decimal
from enum import StrEnum
from uuid import UUID

from pydantic import AwareDatetime, JsonValue

from mermia_contracts.db.overrides import ImportBatchStats, PaymentMix, TenantSettings
from mermia_contracts.db.types import (
    Bytes,
    Cents,
    Factor,
    Fraction,
    PercentPoints,
    Quantity,
    RowModel,
    UnitPricePesosPerBaseUnit,
    UnitPricePesosPerPurchaseUnit,
    Usd,
)


class ActorKind(StrEnum):
    user = "user"
    system = "system"
    agent = "agent"


class BaseUnit(StrEnum):
    g = "g"
    ml = "ml"
    pza = "pza"


class BatchQuality(StrEnum):
    file = "file"
    push = "push"
    ocr = "ocr"


class BatchStatus(StrEnum):
    received = "received"
    rejected = "rejected"
    parsed = "parsed"
    needs_review = "needs_review"
    applied = "applied"
    rolled_back = "rolled_back"
    superseded = "superseded"


class CashMovementKind(StrEnum):
    cash_in = "cash_in"
    cash_out = "cash_out"
    withdrawal = "withdrawal"
    correction = "correction"
    write_off = "write_off"
    tip_payout = "tip_payout"


class Channel(StrEnum):
    whatsapp = "whatsapp"
    web = "web"
    pos = "pos"


class CheckStatus(StrEnum):
    open = "open"
    paid = "paid"


class CostConfidence(StrEnum):
    confirmed = "confirmed"
    estimated = "estimated"
    missing = "missing"


class CountStatus(StrEnum):
    open = "open"
    closed = "closed"


class DevicePlatform(StrEnum):
    ios = "ios"
    android = "android"
    macos = "macos"
    windows = "windows"
    web = "web"


class ExpenseKind(StrEnum):
    fixed = "fixed"
    variable = "variable"


class FiscalStatus(StrEnum):
    none = "none"
    requested = "requested"
    in_global = "in_global"
    stamped = "stamped"


class IngredientPriceSource(StrEnum):
    cfdi = "cfdi"
    nota = "nota"
    sr_import = "sr_import"
    manual = "manual"
    benchmark = "benchmark"


class IssueSeverity(StrEnum):
    info = "info"
    warning = "warning"
    error = "error"


class LlmRoute(StrEnum):
    template = "template"
    haiku = "haiku"
    sonnet = "sonnet"
    fallback = "fallback"


class MemberRole(StrEnum):
    owner = "owner"
    manager = "manager"
    admin = "admin"
    support = "support"
    cashier = "cashier"
    waiter = "waiter"
    kitchen = "kitchen"


class MenuItemKind(StrEnum):
    dish = "dish"
    drink = "drink"
    modifier = "modifier"
    combo = "combo"
    other = "other"


class MetaPricingCategory(StrEnum):
    marketing = "marketing"
    utility = "utility"
    authentication = "authentication"
    service = "service"


class OrderEventKind(StrEnum):
    opened = "opened"
    sent = "sent"
    table_changed = "table_changed"
    waiter_changed = "waiter_changed"
    split_changed = "split_changed"
    merged_in = "merged_in"
    merged_out = "merged_out"
    precheck_printed = "precheck_printed"
    closed = "closed"
    receipt_printed = "receipt_printed"
    print_failed = "print_failed"
    print_rerouted = "print_rerouted"
    reprinted = "reprinted"
    reopened = "reopened"
    cancelled = "cancelled"
    discount_removed = "discount_removed"
    kitchen_ready = "kitchen_ready"
    served = "served"
    allergy_checked = "allergy_checked"
    event_vouched = "event_vouched"
    line_remade = "line_remade"
    kitchen_recalled = "kitchen_recalled"
    dish_refunded = "dish_refunded"
    kitchen_fired = "kitchen_fired"
    change_corrected = "change_corrected"
    table_allergy = "table_allergy"
    picked_up = "picked_up"
    kitchen_moved = "kitchen_moved"
    walked_out = "walked_out"


class OrderStatus(StrEnum):
    open = "open"
    closed = "closed"
    cancelled = "cancelled"


class PaletteColor(StrEnum):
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


class PaymentMethod(StrEnum):
    cash = "cash"
    card = "card"
    transfer = "transfer"
    voucher = "voucher"
    other = "other"


class PendingChangeStatus(StrEnum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"
    expired = "expired"
    conflict = "conflict"
    applied = "applied"
    failed = "failed"


class ProposedVia(StrEnum):
    agent = "agent"
    dashboard = "dashboard"
    import_ = "import"
    pos = "pos"


class PurchaseDocKind(StrEnum):
    cfdi = "cfdi"
    nota_photo = "nota_photo"
    manual = "manual"


class PurchaseStatus(StrEnum):
    draft = "draft"
    confirmed = "confirmed"
    reversed = "reversed"


class RecipeStatus(StrEnum):
    draft = "draft"
    confirmed = "confirmed"


class RecurringPeriod(StrEnum):
    weekly = "weekly"
    biweekly = "biweekly"
    monthly = "monthly"


class ReportKind(StrEnum):
    weekly = "weekly"
    daily = "daily"


class SaleChannel(StrEnum):
    dine_in = "dine_in"
    takeout = "takeout"
    delivery_app = "delivery_app"
    delivery = "delivery"
    counter = "counter"


class ShiftStatus(StrEnum):
    open = "open"
    closed = "closed"


class SourceKind(StrEnum):
    sr_report = "sr_report"
    sr_corte_email = "sr_corte_email"
    sr_erp_push = "sr_erp_push"
    sr_connector = "sr_connector"
    cfdi = "cfdi"
    photo_ocr = "photo_ocr"
    manual = "manual"
    mermia_pos = "mermia_pos"


class SplitMode(StrEnum):
    none = "none"
    by_item = "by_item"
    equal = "equal"
    by_seat = "by_seat"


class StationKind(StrEnum):
    kitchen = "kitchen"
    bar = "bar"
    other = "other"


class StockMovementKind(StrEnum):
    opening_balance = "opening_balance"
    purchase = "purchase"
    purchase_reversal = "purchase_reversal"
    sale = "sale"
    sale_return = "sale_return"
    production_in = "production_in"
    production_out = "production_out"
    waste = "waste"
    count_adjustment = "count_adjustment"
    manual_adjustment = "manual_adjustment"


class StorageAreaKind(StrEnum):
    kitchen = "kitchen"
    bar = "bar"
    storeroom = "storeroom"
    other = "other"


class SupplierKind(StrEnum):
    cfdi = "cfdi"
    market = "market"
    other = "other"


class TicketStatus(StrEnum):
    paid = "paid"
    cancelled = "cancelled"


class YieldSource(StrEnum):
    default = "default"
    measured = "measured"


class AlertRow(RowModel):
    """Row of public.alert. rls_class=L;loc_col=location_id;perm=alerts.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    kind: str
    subject: str | None = None
    value: Decimal | None = None
    threshold: Decimal | None = None
    status: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    menu_item_id: UUID | None = None
    ingredient_id: UUID | None = None
    as_of: dt.date | None = None
    urgent: bool
    awaits_confirmation: bool
    old_unit_price: UnitPricePesosPerBaseUnit | None = None
    new_unit_price: UnitPricePesosPerBaseUnit | None = None
    avg_unit_price: UnitPricePesosPerBaseUnit | None = None
    confidence: CostConfidence | None = None
    evaluated_on: dt.date | None = None
    severity: str
    title_es: str | None = None
    body_es: str | None = None
    acknowledged_by: UUID | None = None
    acknowledged_at: AwareDatetime | None = None
    stock_count_id: UUID | None = None
    data: JsonValue | None = None
    shift_id: UUID | None = None


class ApiIdempotencyKeyRow(RowModel):
    """Row of public.api_idempotency_key. rls_class=X."""

    id: UUID
    tenant_id: UUID
    user_id: UUID
    key_hash: str
    fingerprint: str
    status: int
    response: JsonValue
    created_at: AwareDatetime
    expires_at: AwareDatetime


class AppUserRow(RowModel):
    """Row of public.app_user. rls_class=X."""

    id: UUID
    name: str
    phone_e164: str | None = None
    email: str | None = None
    auth_user_id: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class AuditLogRow(RowModel):
    """Row of public.audit_log. rls_class=F;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    ts: AwareDatetime
    actor_user_id: UUID | None = None
    actor_kind: ActorKind
    channel: Channel | None = None
    action: str
    entity_type: str | None = None
    entity_id: UUID | None = None
    before: JsonValue | None = None
    after: JsonValue | None = None
    pending_change_id: UUID | None = None
    batch_id: UUID | None = None
    request_id: str | None = None


class CaptureUsageRow(RowModel):
    """Row of public.capture_usage. rls_class=X."""

    id: UUID
    tenant_id: UUID
    period: str
    kind: str
    used: int
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class CardTerminalRow(RowModel):
    """Row of public.card_terminal. rls_class=L;loc_col=location_id;perm=finance.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    name: str
    fee_pct: PercentPoints
    starts_on: dt.date
    ends_on: dt.date | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ChannelIdentityRow(RowModel):
    """Row of public.channel_identity. rls_class=X."""

    id: UUID
    user_id: UUID
    channel: Channel
    external_id: str
    verified_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ConsentLogRow(RowModel):
    """Row of public.consent_log. rls_class=X."""

    id: UUID
    user_id: UUID
    notice_version: str
    channel: Channel
    accepted_at: AwareDatetime
    message_types: list[str]
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ConversationRow(RowModel):
    """Row of public.conversation. rls_class=X."""

    id: UUID
    tenant_id: UUID
    user_id: UUID
    channel: Channel
    summary: str | None = None
    last_turns: JsonValue
    window_open_until: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class DailyLocationMetricsRow(RowModel):
    """Row of public.daily_location_metrics. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    business_date: dt.date
    net_sales: Cents
    currency: str
    tickets: int | None = None
    avg_ticket: Cents | None = None
    theoretical_food_cost_pct: PercentPoints | None = None
    cost_coverage_pct: PercentPoints | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class DailySalesAggRow(RowModel):
    """Row of public.daily_sales_agg. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    source_id: UUID
    external_id: str | None = None
    batch_id: UUID
    business_date: dt.date
    net_sales: Cents
    tax: Cents | None = None
    tickets: int | None = None
    guests: int | None = None
    discounts: Cents | None = None
    cancellations_amount: Cents | None = None
    cancellations_count: int | None = None
    payment_mix: PaymentMix
    tips: Cents | None = None
    currency: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class DevicePairingCodeRow(RowModel):
    """Row of public.device_pairing_code. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    code_hash: str
    expires_at: AwareDatetime
    used_at: AwareDatetime | None = None
    created_by: UUID
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    device_id: UUID | None = None
    device_name: str
    retry_hash: str | None = None


class DevicePairingFailureRow(RowModel):
    """Row of public.device_pairing_failure. rls_class=X."""

    id: UUID
    address: str
    failed_at: AwareDatetime
    site: str | None = None
    forgiven_at: AwareDatetime | None = None


class DiningAreaRow(RowModel):
    """Row of public.dining_area. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    name: str
    sort_order: int
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class DiningTableRow(RowModel):
    """Row of public.dining_table. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    area_id: UUID
    label: str
    seats: int | None = None
    sort_order: int
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class DishCostBackfillRow(RowModel):
    """Row of public.dish_cost_backfill. rls_class=X."""

    id: UUID
    tenant_id: UUID
    pending_change_id: UUID
    from_date: dt.date
    to_date: dt.date
    next_before: dt.date
    done_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    attempts: int
    last_error: str | None = None


class DishCostSnapshotRow(RowModel):
    """Row of public.dish_cost_snapshot. rls_class=L;loc_col=location_id;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    menu_item_id: UUID
    location_id: UUID
    date: dt.date
    cost: Cents
    price_net: Cents
    margin: Cents
    currency: str
    food_cost_pct: PercentPoints | None = None
    confidence: CostConfidence
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ExpenseRow(RowModel):
    """Row of public.expense. rls_class=L;loc_col=location_id;perm=finance.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    category_id: UUID
    amount: Cents
    business_date: dt.date
    payment_method: PaymentMethod
    description: str | None = None
    supplier_id: UUID | None = None
    receipt_file_id: UUID | None = None
    cash_movement_id: UUID | None = None
    created_by: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    purchase_line_id: UUID | None = None


class ExpenseCategoryRow(RowModel):
    """Row of public.expense_category. rls_class=T."""

    id: UUID
    tenant_id: UUID
    name: str
    kind: ExpenseKind
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    color: PaletteColor


class ExternalRefRow(RowModel):
    """Row of public.external_ref. rls_class=X."""

    id: UUID
    tenant_id: UUID
    source_id: UUID
    entity_type: str
    external_id: str
    internal_id: UUID
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ImportBatchRow(RowModel):
    """Row of public.import_batch. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    source_id: UUID
    raw_file_id: UUID | None = None
    location_id: UUID | None = None
    parser: str
    slice_key: str
    status: BatchStatus
    stats: ImportBatchStats
    supersedes_batch_id: UUID | None = None
    quality: BatchQuality
    applied_by: UUID | None = None
    applied_at: AwareDatetime | None = None
    rolled_back_by: UUID | None = None
    rolled_back_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ImportIssueRow(RowModel):
    """Row of public.import_issue. rls_class=LP."""

    id: UUID
    tenant_id: UUID
    batch_id: UUID
    severity: IssueSeverity
    code: str
    message_es: str
    row_ref: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class IngredientRow(RowModel):
    """Row of public.ingredient. rls_class=T;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    name: str
    base_unit: BaseUnit
    category: str | None = None
    default_yield_pct: PercentPoints
    yield_source: YieldSource
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    is_active: bool
    is_prepared: bool
    default_supplier_id: UUID | None = None
    buys_with_iva: bool


class IngredientAliasRow(RowModel):
    """Row of public.ingredient_alias. rls_class=T;perm=purchasing.read."""

    id: UUID
    tenant_id: UUID
    supplier_id: UUID
    source_text: str
    ingredient_id: UUID | None = None
    pack_qty: Quantity | None = None
    pack_unit: str | None = None
    confirmed_by: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    expense_category_id: UUID | None = None
    unit_code: str | None = None
    purchase_doc_id: UUID | None = None


class IngredientImportRow(RowModel):
    """Row of public.ingredient_import. rls_class=T;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    created_by: UUID
    ingredient_ids: list[UUID]
    recipes: JsonValue
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class IngredientLocationRow(RowModel):
    """Row of public.ingredient_location. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    ingredient_id: UUID
    location_id: UUID
    storage_area_id: UUID | None = None
    min_qty: Quantity | None = None
    max_qty: Quantity | None = None
    tolerance_pct: PercentPoints | None = None
    shelf_order: int
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class IngredientPriceRow(RowModel):
    """Row of public.ingredient_price. rls_class=T;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    ingredient_id: UUID
    unit_price_net: UnitPricePesosPerBaseUnit
    effective_from: dt.date
    effective_to: dt.date | None = None
    source: IngredientPriceSource
    source_ref: str | None = None
    confidence: str | None = None
    batch_id: UUID | None = None
    pending_change_id: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    entered_by: UUID | None = None


class ItemSalesAggRow(RowModel):
    """Row of public.item_sales_agg. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    source_id: UUID
    external_id: str | None = None
    batch_id: UUID
    period_from: dt.date
    period_to: dt.date
    menu_item_id: UUID
    units: Quantity
    gross: Cents
    discount: Cents
    net: Cents
    currency: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class LlmUsageRow(RowModel):
    """Row of public.llm_usage. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    user_id: UUID | None = None
    ts: AwareDatetime
    request_id: str | None = None
    route: LlmRoute
    model: str | None = None
    input_tokens: int | None = None
    cache_read_tokens: int | None = None
    cache_write_tokens: int | None = None
    output_tokens: int | None = None
    cost_usd: Usd | None = None
    latency_ms: int | None = None
    tool_calls: int | None = None
    validator_result: str | None = None
    error: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class LocationRow(RowModel):
    """Row of public.location. rls_class=L;loc_col=id."""

    id: UUID
    tenant_id: UUID
    name: str
    timezone: str
    address: str | None = None
    sr_version: str | None = None
    sr_edition: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    closed_weekdays: list[int]
    business_day_cutoff: dt.time
    receipt: JsonValue
    quick_notes: JsonValue
    seats_enabled: bool
    waiters_collect: bool


class MembershipRow(RowModel):
    """Row of public.membership. rls_class=X."""

    id: UUID
    tenant_id: UUID
    user_id: UUID
    role: MemberRole
    location_ids: list[UUID] | None = None
    all_locations: bool
    can_approve: list[str]
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class MenuCategoryRow(RowModel):
    """Row of public.menu_category. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    source_id: UUID | None = None
    external_id: str | None = None
    batch_id: UUID | None = None
    name: str
    parent_id: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    sort_order: int
    is_active: bool
    target_food_cost_pct: PercentPoints | None = None


class MenuItemRow(RowModel):
    """Row of public.menu_item. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    source_id: UUID | None = None
    external_id: str | None = None
    batch_id: UUID | None = None
    name: str
    normalized_name: str | None = None
    category_id: UUID | None = None
    kind: MenuItemKind
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    short_name: str | None = None
    sort_order: int
    sku: str | None = None
    open_price: bool
    sold_by_weight: bool
    min_weight_kg: Quantity | None = None
    min_price: Cents | None = None
    target_food_cost_pct: PercentPoints | None = None
    description: str | None = None
    allergens: list[str]


class MenuItemLocationRow(RowModel):
    """Row of public.menu_item_location. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    menu_item_id: UUID
    station_id: UUID | None = None
    is_available: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    availability_changed_at: AwareDatetime | None = None
    sold_out_until: AwareDatetime | None = None
    sold_out_by: UUID | None = None


class MenuItemMinWeightChangeRow(RowModel):
    """Row of public.menu_item_min_weight_change. rls_class=X."""

    id: UUID
    tenant_id: UUID
    menu_item_id: UUID
    changed_at: AwareDatetime
    weight_before: Quantity | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class MenuItemModifierGroupRow(RowModel):
    """Row of public.menu_item_modifier_group. rls_class=T."""

    id: UUID
    tenant_id: UUID
    menu_item_id: UUID
    group_id: UUID
    sort_order: int
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class MenuItemPriceRow(RowModel):
    """Row of public.menu_item_price. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    source_id: UUID | None = None
    external_id: str | None = None
    batch_id: UUID | None = None
    menu_item_id: UUID
    price_gross: Cents
    currency: str
    tax_rate: Fraction | None = None
    effective_from: dt.date
    effective_to: dt.date | None = None
    source: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class MessageLogRow(RowModel):
    """Row of public.message_log. rls_class=X."""

    id: UUID
    tenant_id: UUID
    wa_message_id: str
    direction: str
    template: str | None = None
    pricing_category: MetaPricingCategory | None = None
    billable: bool | None = None
    cost_usd: Usd | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ModifierGroupRow(RowModel):
    """Row of public.modifier_group. rls_class=T."""

    id: UUID
    tenant_id: UUID
    name: str
    min_select: int
    max_select: int
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ModifierLinkRow(RowModel):
    """Row of public.modifier_link. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    source_id: UUID | None = None
    external_id: str | None = None
    batch_id: UUID | None = None
    menu_item_id: UUID
    modifier_item_id: UUID
    price_delta: Cents
    currency: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ModifierOptionRow(RowModel):
    """Row of public.modifier_option. rls_class=T."""

    id: UUID
    tenant_id: UUID
    group_id: UUID
    name: str
    price_delta: Cents
    sort_order: int
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    station_id: UUID | None = None


class ModifierOptionEffectRow(RowModel):
    """Row of public.modifier_option_effect. rls_class=T;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    option_id: UUID
    ingredient_id: UUID
    qty_delta: Quantity
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PaymentRow(RowModel):
    """Row of public.payment. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    source_id: UUID
    external_id: str | None = None
    batch_id: UUID
    ticket_id: UUID
    method: PaymentMethod
    amount: Cents
    tip: Cents
    currency: str
    provider: str | None = None
    provider_ref: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PayrollEntryRow(RowModel):
    """Row of public.payroll_entry. rls_class=L;loc_col=location_id;perm=finance.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    period_start: dt.date
    period_end: dt.date
    amount: Cents
    area: str | None = None
    note: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PendingChangeRow(RowModel):
    """Row of public.pending_change. rls_class=F;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    kind: str
    target_type: str | None = None
    target_id: UUID | None = None
    base_version: int | None = None
    payload: JsonValue
    diff: JsonValue | None = None
    proposed_by_user: UUID | None = None
    proposed_via: ProposedVia
    required_role: MemberRole | None = None
    status: PendingChangeStatus
    expires_at: AwareDatetime | None = None
    resolved_by: UUID | None = None
    resolved_at: AwareDatetime | None = None
    resolved_via: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PosCashMovementRow(RowModel):
    """Row of public.pos_cash_movement. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    shift_id: UUID
    kind: CashMovementKind
    amount: Cents
    reason_code: str
    note: str | None = None
    expense_category_id: UUID | None = None
    corrects_id: UUID | None = None
    created_at_device: AwareDatetime
    created_by: UUID
    authorized_by: UUID | None = None
    device_id: UUID
    change_seq: int
    created_at: AwareDatetime
    flags: list[str]
    authorization_proof: str | None = None
    from_staff_id: UUID | None = None
    covers_payment_ids: list[UUID] | None = None
    from_shift_id: UUID | None = None


class PosCheckRow(RowModel):
    """Row of public.pos_check. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    order_id: UUID
    seq: int
    label: str | None = None
    equal_part: int | None = None
    equal_parts: int | None = None
    status: CheckStatus
    fiscal_status: FiscalStatus
    subtotal: Cents
    discount_total: Cents
    tax: Cents
    total: Cents
    tip: Cents
    paid: Cents
    due: Cents
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    in_split: bool
    gross: Cents


class PosDeviceRow(RowModel):
    """Row of public.pos_device. rls_class=L;loc_col=location_id;perm=devices.manage."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    name: str
    platform: DevicePlatform
    app_version: str
    folio_prefix: str
    token_hash: str
    paired_by: UUID
    paired_at: AwareDatetime
    last_seen_at: AwareDatetime | None = None
    revoked_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    verifier_key_salt: bytes
    verifier_key_version: int
    pairing_code_id: UUID | None = None
    outbox_count: int | None = None
    outbox_oldest_at: AwareDatetime | None = None
    outbox_reported_at: AwareDatetime | None = None


class PosFacturaRequestRow(RowModel):
    """Row of public.pos_factura_request. rls_class=L;loc_col=location_id;perm=pos.reopen."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    device_id: UUID
    order_id: UUID
    check_id: UUID | None = None
    rfc: str
    email: str
    name: str | None = None
    postal_code: str | None = None
    tax_regime: str | None = None
    flags: list[str]
    requested_at: AwareDatetime
    requested_by: UUID | None = None
    done_at: AwareDatetime | None = None
    done_by: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PosOrderRow(RowModel):
    """Row of public.pos_order. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    business_date: dt.date
    folio: str
    channel: SaleChannel
    table_id: UUID | None = None
    table_label: str | None = None
    guests: int | None = None
    status: OrderStatus
    split_mode: SplitMode
    reopen_count: int
    opened_at: AwareDatetime
    opened_by: UUID
    assigned_to: UUID
    device_id: UUID
    closed_at: AwareDatetime | None = None
    cancelled_at: AwareDatetime | None = None
    merged_into_order_id: UUID | None = None
    note: str | None = None
    discount: JsonValue | None = None
    subtotal: Cents
    discount_total: Cents
    tax: Cents
    total: Cents
    tip: Cents
    paid: Cents
    due: Cents
    flags: list[str]
    client_updated_at: AwareDatetime
    change_seq: int
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    table_changed_at: AwareDatetime | None = None
    guests_changed_at: AwareDatetime | None = None
    assigned_to_changed_at: AwareDatetime | None = None
    note_changed_at: AwareDatetime | None = None
    channel_changed_at: AwareDatetime | None = None
    discount_changed_at: AwareDatetime | None = None
    split_changed_at: AwareDatetime | None = None
    gross: Cents
    ended_seq: int | None = None
    merged_seq: int | None = None
    end_received_at: AwareDatetime | None = None
    end_history: JsonValue
    name: str | None = None
    name_changed_at: AwareDatetime | None = None
    pickup_at: AwareDatetime | None = None
    pickup_changed_at: AwareDatetime | None = None
    pickup_due_at: AwareDatetime | None = None


class PosOrderEventRow(RowModel):
    """Row of public.pos_order_event. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    order_id: UUID
    kind: OrderEventKind
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    device_id: UUID
    reason_code: str | None = None
    note: str | None = None
    data: JsonValue
    created_at: AwareDatetime
    authorization_proof: str | None = None
    unproven: bool
    waste_cost: Cents | None = None


class PosOrderLineRow(RowModel):
    """Row of public.pos_order_line. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    order_id: UUID
    check_id: UUID
    menu_item_id: UUID
    name: str
    qty: Quantity
    price: Cents
    tax_rate: Fraction
    modifiers: JsonValue
    note: str | None = None
    seat: int | None = None
    station_id: UUID | None = None
    created_at_device: AwareDatetime
    created_by: UUID
    device_id: UUID
    sent_at: AwareDatetime | None = None
    void_at: AwareDatetime | None = None
    void_by: UUID | None = None
    void_authorized_by: UUID | None = None
    void_reason_code: str | None = None
    void_note: str | None = None
    void_was_prepared: bool | None = None
    discount: JsonValue | None = None
    gross: Cents
    discount_total: Cents
    net: Cents
    tax: Cents
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    check_changed_at: AwareDatetime | None = None
    discount_changed_at: AwareDatetime | None = None
    short_name: str | None = None
    replaces_line_id: UUID | None = None
    superseded_by: UUID | None = None
    void_authorization_proof: str | None = None
    sold_by_weight: bool | None = None
    price_approved_at: AwareDatetime | None = None
    price_approved_by: UUID | None = None
    price_authorization_proof: str | None = None
    price_approval_verified: bool
    round_id: UUID | None = None
    allergy: JsonValue | None = None
    void_received_at: AwareDatetime | None = None
    share_check_ids: list[UUID]
    held: bool
    hold_changed_at: AwareDatetime | None = None
    void_quick: bool
    sent_received_at: AwareDatetime | None = None


class PosPaymentRow(RowModel):
    """Row of public.pos_payment. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    order_id: UUID
    check_id: UUID
    shift_id: UUID
    method: PaymentMethod
    amount: Cents
    tip: Cents
    tendered: Cents | None = None
    change: Cents | None = None
    reference: str | None = None
    created_at_device: AwareDatetime
    created_by: UUID
    device_id: UUID
    reversal_at: AwareDatetime | None = None
    reversal_by: UUID | None = None
    reversal_authorized_by: UUID | None = None
    reversal_reason_code: str | None = None
    reversal_note: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    reversal_authorization_proof: str | None = None
    tip_authorized_by: UUID | None = None
    tip_authorization_proof: str | None = None
    reversal_received_at: AwareDatetime | None = None
    terminal_id: UUID | None = None
    at_table: bool
    reversal_device_id: UUID | None = None
    replaces_payment_id: UUID | None = None


class PosPinSessionRow(RowModel):
    """Row of public.pos_pin_session. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    staff_id: UUID
    device_id: UUID
    started_at: AwareDatetime
    proof: str
    flags: list[str]
    created_at: AwareDatetime


class PosPushKeyRow(RowModel):
    """Row of public.pos_push_key. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    device_id: UUID
    key_hash: str
    fingerprint: str
    response: JsonValue
    expires_at: AwareDatetime
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PosSalesCutoverRow(RowModel):
    """Row of public.pos_sales_cutover. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    cutover_date: dt.date
    set_by: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PosSalesCutoverPendingRow(RowModel):
    """Row of public.pos_sales_cutover_pending. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    from_date: dt.date
    to_date: dt.date
    done_date: dt.date | None = None
    done_order: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PosSalesGapRow(RowModel):
    """Row of public.pos_sales_gap. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    order_id: UUID
    business_date: dt.date
    reason: str
    detail: str
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    acknowledged_seq: int | None = None
    acknowledged_by: UUID | None = None
    acknowledged_as: JsonValue | None = None


class PosSalesHoldClearRow(RowModel):
    """Row of public.pos_sales_hold_clear. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    order_id: UUID
    change_seq: int
    flags: list[str]
    cleared_by: UUID
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    merge_target: UUID | None = None
    money: JsonValue | None = None


class PosSessionTokenRow(RowModel):
    """Row of public.pos_session_token. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    pin_session_id: UUID
    device_id: UUID
    staff_id: UUID
    token_hash: str
    expires_at: AwareDatetime
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PosShiftRow(RowModel):
    """Row of public.pos_shift. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    device_id: UUID
    business_date: dt.date
    opened_at: AwareDatetime
    opened_by: UUID
    opening_float: Cents
    status: ShiftStatus
    closed_at: AwareDatetime | None = None
    closed_by: UUID | None = None
    counted: JsonValue | None = None
    counted_cash: Cents | None = None
    device_expected_cash: Cents | None = None
    expected_cash: Cents | None = None
    difference: Cents | None = None
    close_note: str | None = None
    flags: list[str]
    client_updated_at: AwareDatetime
    change_seq: int
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    received: JsonValue
    close_recount_reason: str | None = None
    resolved_at: AwareDatetime | None = None
    resolved_by: UUID | None = None
    resolved_opening_float: Cents | None = None
    resolved_counted_cash: Cents | None = None
    resolved_reason: str | None = None
    recount: JsonValue | None = None
    took_part: list[UUID]
    took_part_overflow: bool
    resolved_reason_by: UUID | None = None
    close_received_at: AwareDatetime | None = None
    close_opening_float: Cents | None = None
    close_hand_ins_left: JsonValue | None = None
    close_authorized_by: UUID | None = None
    close_authorization_proof: str | None = None


class PosTableMarkRow(RowModel):
    """Row of public.pos_table_mark. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    table_id: UUID
    held: bool | None = None
    held_for: str | None = None
    hold_name: str | None = None
    hold_changed_at: AwareDatetime | None = None
    hold_by: UUID | None = None
    out_of_service: bool | None = None
    service_changed_at: AwareDatetime | None = None
    service_by: UUID | None = None


class PrepStationRow(RowModel):
    """Row of public.prep_station. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    name: str
    kind: StationKind
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PriceSuggestionRow(RowModel):
    """Row of public.price_suggestion. rls_class=L;loc_col=location_id;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    rule: str
    subject: str | None = None
    value: Decimal | None = None
    threshold: Decimal | None = None
    status: str | None = None
    suggested_price: Cents | None = None
    currency: str
    rationale_code: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ProductionBatchRow(RowModel):
    """Row of public.production_batch. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    recipe_id: UUID
    ingredient_id: UUID
    produced_qty: Quantity
    expected_qty: Quantity
    produced_at: AwareDatetime
    created_by: UUID
    note: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ProductionBatchCostRow(RowModel):
    """Row of public.production_batch_cost. rls_class=L;loc_col=location_id;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    production_batch_id: UUID
    unit_cost: UnitPricePesosPerBaseUnit
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PurchaseDocRow(RowModel):
    """Row of public.purchase_doc. rls_class=T;perm=purchasing.read."""

    id: UUID
    tenant_id: UUID
    supplier_id: UUID | None = None
    kind: PurchaseDocKind
    cfdi_uuid: UUID | None = None
    issued_at: AwareDatetime | None = None
    subtotal: Cents | None = None
    total: Cents | None = None
    currency: str
    raw_file_id: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    location_id: UUID | None = None
    status: PurchaseStatus
    document_date: dt.date | None = None
    received_at: AwareDatetime | None = None
    tax: Cents | None = None
    created_by: UUID | None = None
    confirmed_by: UUID | None = None
    confirmed_at: AwareDatetime | None = None
    reverses_purchase_id: UUID | None = None
    note: str | None = None
    folio: str | None = None
    issuer_name: str | None = None
    issuer_rfc: str | None = None
    replaced_by_purchase_id: UUID | None = None
    rest_of_purchase_id: UUID | None = None


class PurchaseLineRow(RowModel):
    """Row of public.purchase_line. rls_class=T;perm=purchasing.read."""

    id: UUID
    tenant_id: UUID
    purchase_doc_id: UUID
    description: str
    qty: Quantity
    unit: str
    unit_price_net: UnitPricePesosPerPurchaseUnit
    ingredient_id: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    qty_base: Quantity | None = None
    line_total: Cents | None = None
    match: str
    expense_category_id: UUID | None = None
    unit_code: str | None = None
    purchase_order_line_id: UUID | None = None
    includes_iva: bool | None = None
    invoiced_qty_base: Quantity | None = None


class PurchaseOrderRow(RowModel):
    """Row of public.purchase_order. rls_class=L;loc_col=location_id;perm=purchasing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    supplier_id: UUID | None = None
    created_by: UUID
    cancelled_at: AwareDatetime | None = None
    cancelled_by: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class PurchaseOrderLineRow(RowModel):
    """Row of public.purchase_order_line. rls_class=L;loc_col=location_id;perm=purchasing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    purchase_order_id: UUID
    ingredient_id: UUID
    qty: Quantity
    unit: str
    qty_base: Quantity
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class RawFileRow(RowModel):
    """Row of public.raw_file. rls_class=X."""

    id: UUID
    tenant_id: UUID
    storage_path: str
    sha256: str
    mime: str | None = None
    filename: str | None = None
    size: Bytes | None = None
    received_via: str | None = None
    sender_user_id: UUID | None = None
    received_at: AwareDatetime
    retention_until: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    purpose: str | None = None


class RecipeRow(RowModel):
    """Row of public.recipe. rls_class=T;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    menu_item_id: UUID | None = None
    produces_ingredient_id: UUID | None = None
    recipe_version: int
    effective_from: dt.date | None = None
    effective_to: dt.date | None = None
    yield_qty: Quantity | None = None
    status: RecipeStatus
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class RecipeLineRow(RowModel):
    """Row of public.recipe_line. rls_class=T;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    recipe_id: UUID
    ingredient_id: UUID | None = None
    sub_recipe_id: UUID | None = None
    qty_base: Quantity
    yield_override_pct: PercentPoints | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    qty: Quantity | None = None
    unit: str | None = None


class RecurringExpenseRow(RowModel):
    """Row of public.recurring_expense. rls_class=L;loc_col=location_id;perm=finance.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    category_id: UUID
    name: str
    amount: Cents
    period: RecurringPeriod
    proration: str
    starts_on: dt.date
    ends_on: dt.date | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class ReportRunRow(RowModel):
    """Row of public.report_run. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    kind: ReportKind
    period_from: dt.date | None = None
    period_to: dt.date | None = None
    recipients: list[UUID]
    template: str | None = None
    status: str | None = None
    wa_message_ids: list[str]
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class SaleDepletionFailureRow(RowModel):
    """Row of public.sale_depletion_failure. rls_class=X."""

    id: UUID
    tenant_id: UUID
    line_id: UUID
    reason: str
    attempts: int
    failed_at: AwareDatetime
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class SaleLineRow(RowModel):
    """Row of public.sale_line. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    source_id: UUID
    external_id: str | None = None
    batch_id: UUID
    ticket_id: UUID
    menu_item_id: UUID
    parent_line_id: UUID | None = None
    qty: Quantity
    unit_price: Cents
    discount: Cents
    tax: Cents
    net: Cents
    currency: str
    is_void: bool
    void_reason: str | None = None
    voided_by: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class SaleTicketRow(RowModel):
    """Row of public.sale_ticket. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    source_id: UUID
    external_id: str | None = None
    batch_id: UUID
    business_date: dt.date
    opened_at: AwareDatetime | None = None
    closed_at: AwareDatetime | None = None
    channel: SaleChannel | None = None
    area: str | None = None
    table_label: str | None = None
    guests: int | None = None
    staff_id: UUID | None = None
    subtotal: Cents
    discount: Cents
    tax: Cents
    tip: Cents
    total: Cents
    currency: str
    status: TicketStatus
    fiscal_status: FiscalStatus
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    voids_only: bool
    refund_of: UUID | None = None


class SalesGoalRow(RowModel):
    """Row of public.sales_goal. rls_class=L;loc_col=location_id;perm=finance.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    weekday: int
    amount: Cents
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class SourceRow(RowModel):
    """Row of public.source. rls_class=L;loc_col=location_id;perm=reports.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    kind: SourceKind
    config: JsonValue
    api_key_hash: str | None = None
    status: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class StaffRow(RowModel):
    """Row of public.staff. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    location_id: UUID | None = None
    source_id: UUID | None = None
    external_id: str | None = None
    batch_id: UUID | None = None
    display_name: str
    role: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    pos_role: MemberRole | None = None
    is_active: bool
    user_id: UUID | None = None
    pin_salt: bytes | None = None
    pin_key_sealed: bytes | None = None
    pin_iterations: int | None = None
    pin_digits: int | None = None


class StaffLocationRow(RowModel):
    """Row of public.staff_location. rls_class=L;loc_col=location_id."""

    id: UUID
    tenant_id: UUID
    staff_id: UUID
    location_id: UUID
    pin_lookup: bytes | None = None
    staff_is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class StockCountRow(RowModel):
    """Row of public.stock_count. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    storage_area_ids: list[UUID]
    status: CountStatus
    started_at: AwareDatetime
    started_by: UUID
    closed_at: AwareDatetime | None = None
    closed_by: UUID | None = None
    note: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class StockCountExpectedRow(RowModel):
    """Row of public.stock_count_expected. rls_class=L;loc_col=location_id;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    count_line_id: UUID
    expected_qty: Quantity
    unit_cost: UnitPricePesosPerBaseUnit | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class StockCountLineRow(RowModel):
    """Row of public.stock_count_line. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    count_id: UUID
    ingredient_id: UUID
    storage_area_id: UUID | None = None
    counted_qty: Quantity | None = None
    entries: JsonValue
    counted_by: UUID | None = None
    counted_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class StockLevelRow(RowModel):
    """Row of public.stock_level. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    ingredient_id: UUID
    on_hand: Quantity
    last_counted_at: AwareDatetime | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class StockMovementRow(RowModel):
    """Row of public.stock_movement. rls_class=L;loc_col=location_id;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    ingredient_id: UUID
    kind: StockMovementKind
    qty_delta: Quantity
    unit_cost: UnitPricePesosPerBaseUnit | None = None
    value: Cents | None = None
    occurred_at: AwareDatetime
    business_date: dt.date
    source_type: str
    source_id: UUID
    source_line_id: UUID | None = None
    created_by: UUID | None = None
    note: str | None = None
    created_at: AwareDatetime


class StorageAreaRow(RowModel):
    """Row of public.storage_area. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    name: str
    kind: StorageAreaKind
    sort_order: int
    is_active: bool
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class SupplierRow(RowModel):
    """Row of public.supplier. rls_class=T;perm=purchasing.read."""

    id: UUID
    tenant_id: UUID
    name: str
    rfc: str | None = None
    kind: SupplierKind
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    contact_name: str | None = None
    phone: str | None = None
    delivery_days: list[int]
    notes: str | None = None
    is_active: bool


class SyncChangeRow(RowModel):
    """Row of public.sync_change. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    seq: int
    entity_type: str
    entity_id: UUID
    deleted: bool
    at: AwareDatetime


class SyncCounterRow(RowModel):
    """Row of public.sync_counter. rls_class=X."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    last_seq: int
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    pruned_through: int
    dated_through: dt.date | None = None
    xact_id: int | None = None
    xact_started: AwareDatetime | None = None
    xact_first_seq: int | None = None


class TenantRow(RowModel):
    """Row of public.tenant. rls_class=T."""

    id: UUID
    name: str
    rfc: str | None = None
    plan: str | None = None
    settings: TenantSettings
    status: str | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    alerts_read_at: AwareDatetime | None = None


class TenantTaxRateChangeRow(RowModel):
    """Row of public.tenant_tax_rate_change. rls_class=X."""

    id: UUID
    tenant_id: UUID
    changed_at: AwareDatetime
    rate_before: Fraction
    rate_after: Fraction
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class UnitConversionRow(RowModel):
    """Row of public.unit_conversion. rls_class=T;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    ingredient_id: UUID | None = None
    from_unit: str
    to_unit: str
    factor: Factor
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
    is_default_purchase_unit: bool


class WasteEntryRow(RowModel):
    """Row of public.waste_entry. rls_class=L;loc_col=location_id;perm=inventory.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    ingredient_id: UUID | None = None
    menu_item_id: UUID | None = None
    qty: Quantity
    unit: str
    reason_code: str
    note: str | None = None
    photo_file_id: UUID | None = None
    occurred_at: AwareDatetime
    business_date: dt.date
    created_by: UUID | None = None
    source: str
    order_line_id: UUID | None = None
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int


class WasteEntryCostRow(RowModel):
    """Row of public.waste_entry_cost. rls_class=L;loc_col=location_id;perm=costing.read."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    waste_entry_id: UUID
    value: Cents
    created_at: AwareDatetime
    updated_at: AwareDatetime
    version: int
