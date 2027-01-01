"""Ingredients, recipes and the stock ledger.

Stock is never a number someone overwrites: it is the sum of `StockMovement` rows. A sale, a
purchase, a production batch, waste and a count each add rows; a mistake is fixed with another
row. Quantities are stored in the ingredient's base unit (g, ml or pza); people type them in
whatever unit they buy or cook with and the server converts.

The storeroom's money, the ledger and recipes are costing data (#564, v0.27.0): a caller
without `costing.read` (cashier, waiter, kitchen) reads quantities, and every cost here is null
for them (`NO_COSTING`).

Draft: Arturo owns this half of the contract.
"""

import datetime as dt
from enum import StrEnum
from typing import Annotated, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from tamal_contracts.common import (
    BaseUnit,
    Cents,
    Code,
    Model,
    Name,
    NonNegativeCents,
    Note,
    Pct,
    Qty,
    UnitPrice,
)

UnitName = str  # 'g', 'kg', 'ml', 'l', 'pza', or one of the ingredient's purchase units ('caja')
NO_COSTING = "Null for a caller without `costing.read`."
TYPED_COST = (
    "Pesos per base unit, without IVA, above 0: becomes today's price. "
    "Null = leave the cost alone. Not for a prepared ingredient, whose cost is its recipe's."
)


class StorageAreaKind(StrEnum):
    kitchen = "kitchen"
    bar = "bar"
    storeroom = "storeroom"
    other = "other"


class StorageArea(Model):
    """A shelf, fridge or room that is counted as one block."""

    id: UUID
    location_id: UUID
    name: Name
    kind: StorageAreaKind
    sort_order: int = 0
    is_active: bool = True
    version: int


class StorageAreaCreate(Model):
    location_id: UUID
    name: Name
    kind: StorageAreaKind = StorageAreaKind.storeroom
    sort_order: int = 0


class StorageAreaUpdate(Model):
    name: Name | None = None
    kind: StorageAreaKind | None = None
    sort_order: int | None = None
    is_active: bool | None = None
    version: int | None = None


class PurchaseUnit(Model):
    """How the ingredient is bought: 'caja' = 12 pza, 'costal' = 25000 g."""

    name: Name
    qty_base: Qty = Field(description="How many base units one of these holds. Above 0.")
    is_default: bool = False


class StockLevel(Model):
    """Per location: where it is stored and when to reorder."""

    location_id: UUID
    storage_area_id: UUID | None = None
    min_qty: Qty | None = Field(default=None, description="Reorder when on hand drops below this.")
    max_qty: Qty | None = Field(default=None, description="Order up to this.")
    tolerance_pct: Pct | None = Field(default=None, description="None = the tenant's default.")


class Ingredient(Model):
    id: UUID
    name: Name
    category: str | None = None
    base_unit: BaseUnit
    purchase_units: list[PurchaseUnit] = []
    yield_pct: Pct = Field(description="Usable share after cleaning and trimming. 100 = all.")
    default_supplier_id: UUID | None = None
    is_prepared: bool = Field(default=False, description="True: made in-house by a sub-recipe.")
    levels: list[StockLevel] = []
    current_cost: UnitPrice | None = Field(
        default=None, description="Pesos per base unit today, without IVA. " + NO_COSTING
    )
    buys_with_iva: bool = Field(
        default=False,
        description="The last receipt's total included 16 % IVA: the form starts ticked.",
    )
    is_active: bool = True
    version: int


class IngredientCreate(Model):
    name: Name
    category: str | None = None
    base_unit: BaseUnit
    purchase_units: list[PurchaseUnit] = []
    yield_pct: Pct | None = None
    default_supplier_id: UUID | None = None
    levels: list[StockLevel] = []
    unit_cost: UnitPrice | None = Field(default=None, description=TYPED_COST)


class IngredientUpdate(Model):
    name: Name | None = None
    category: str | None = None
    purchase_units: list[PurchaseUnit] | None = None
    yield_pct: Pct | None = None
    default_supplier_id: UUID | None = None
    levels: list[StockLevel] | None = None
    unit_cost: UnitPrice | None = Field(default=None, description=TYPED_COST)
    is_active: bool | None = None
    version: int | None = None


# Recipes -------------------------------------------------------------------------------------


class RecipeTargetKind(StrEnum):
    menu_item = "menu_item"  # the recipe of a dish
    ingredient = "ingredient"  # a sub-recipe that produces a prepared ingredient


class RecipeStatus(StrEnum):
    draft = "draft"
    confirmed = "confirmed"


class RecipeLine(Model):
    id: UUID
    ingredient_id: UUID = Field(description="A raw ingredient or a prepared one (sub-recipe).")
    qty: Qty
    unit: UnitName
    qty_base: Qty = Field(description="The same quantity in the ingredient's base unit.")
    yield_override_pct: Pct | None = None
    cost: Cents | None = Field(
        default=None, description="This line's share of the cost of one batch."
    )


class RecipeLineInput(Model):
    ingredient_id: UUID
    qty: Qty
    unit: UnitName
    yield_override_pct: Pct | None = None


class Recipe(Model):
    id: UUID
    target_kind: RecipeTargetKind
    target_id: UUID
    target_name: str
    recipe_version: int = Field(description="1, 2, 3... A change makes a new one.")
    effective_from: dt.date
    effective_to: dt.date | None = None
    yield_qty: Qty = Field(
        description="Portions for a dish; base units produced for a sub-recipe (2000 ml)."
    )
    status: RecipeStatus
    lines: list[RecipeLine]
    cost_per_yield_unit: UnitPrice | None = Field(
        default=None, description="Pesos per portion or unit."
    )
    version: int


class RecipeUpsert(Model):
    """Creates the first recipe of a target, or a new version of it from `effective_from`."""

    target_kind: RecipeTargetKind
    target_id: UUID
    effective_from: dt.date | None = Field(
        default=None, description="None = today at the location."
    )
    yield_qty: Qty
    status: RecipeStatus = RecipeStatus.confirmed
    lines: list[RecipeLineInput] = Field(min_length=1)
    recipe_version: int | None = Field(
        default=None,
        ge=0,
        description="The `recipe_version` the sender saw (0: the target had no "
        "recipe). When the recipe is now another one the answer is `409 version_conflict` and "
        "nothing is saved. Not sent: saved as before. The same recipe again writes nothing and "
        "answers the stored one, whatever this says.",
    )


# Import from a spreadsheet -------------------------------------------------------------------


class ImportSheet(StrEnum):
    ingredients = "ingredients"  # the sheet "Insumos"
    recipes = "recipes"  # the sheet "Recetas"


ImportText = Annotated[str, Field(max_length=200)]


class IngredientImportRow(Model):
    """A row of "Insumos", as it was read or as the person corrected it: text, not yet valid."""

    row: int = Field(ge=1, description="Its row in the spreadsheet.")
    name: ImportText = ""
    unit: ImportText = Field(default="", description="kg, l or pza (also g or ml).")
    cost: ImportText = Field(default="", description="Pesos per `unit`, without IVA.")
    min_qty: ImportText = Field(default="", description="In `unit`. Empty = no minimum.")
    yield_pct: ImportText = Field(default="", description="Above 1, to 100. Empty = 100.")
    use_file_cost: bool = Field(
        default=False, description="For an ingredient you already have: take this row's cost."
    )


class RecipeImportRow(Model):
    """A row of "Recetas": one ingredient of one dish."""

    row: int = Field(ge=1, description="Its row in the spreadsheet.")
    dish: ImportText = Field(default="", description="As the menu names it.")
    ingredient: ImportText = ""
    qty: ImportText = Field(default="", description="For one portion.")
    unit: ImportText = ""


class ImportDraft(Model):
    """What would be saved. A row that is left out is not imported."""

    ingredients: list[IngredientImportRow] = Field(default=[], max_length=1000)
    recipes: list[RecipeImportRow] = Field(default=[], max_length=5000)


class ImportProblemCode(StrEnum):
    missing = "missing"
    unknown_unit = "unknown_unit"
    other_unit = "other_unit"  # it does not measure what the ingredient is measured in
    not_a_number = "not_a_number"
    out_of_range = "out_of_range"
    repeated = "repeated"
    unknown_dish = "unknown_dish"
    unknown_ingredient = "unknown_ingredient"
    not_allowed = "not_allowed"  # e.g. the cost of a prepared ingredient


class ImportProblem(Model):
    sheet: ImportSheet
    row: int
    field: str = Field(description="The field of the row to correct, e.g. `unit`.")
    code: ImportProblemCode
    value: str = Field(default="", description="What was written.")
    message_es: str


class ImportExisting(Model):
    """An ingredient you already have. Its cost stays unless the row says `use_file_cost`."""

    row: int
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    current_cost: UnitPrice | None = Field(default=None, description="Per base unit.")
    file_cost: UnitPrice | None = Field(default=None, description="Per base unit.")


class ImportCheck(Model):
    """The draft with what is wrong in it. Nothing is saved while `problems` is not empty."""

    draft: ImportDraft
    problems: list[ImportProblem]
    existing: list[ImportExisting] = Field(description="Only those whose cost differs.")
    new_ingredients: int
    changed_ingredients: int
    recipes: int = Field(description="Dishes that get a recipe or a new version of it.")
    replaced_recipes: list[str] = Field(
        default=[], description="Dishes that already have another recipe: this one replaces it."
    )


class ImportCreate(Model):
    location_id: UUID = Field(description="The minimums are for this location.")
    draft: ImportDraft


class ImportResult(Model):
    id: UUID = Field(description="To undo it.")
    new_ingredients: int
    changed_ingredients: int
    recipes: int


# Stock ---------------------------------------------------------------------------------------


class StockStatus(StrEnum):
    ok = "ok"
    below_min = "below_min"
    negative = "negative"  # a purchase is missing or a recipe is wrong
    no_level = "no_level"  # no minimum configured


class StockItem(Model):
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    storage_area_id: UUID | None = None
    on_hand: Qty = Field(description="Theoretical: the sum of the ledger.")
    unit_cost: UnitPrice | None = Field(default=None, description=NO_COSTING)
    value: Cents | None = Field(default=None, description=NO_COSTING)
    min_qty: Qty | None = None
    max_qty: Qty | None = None
    status: StockStatus
    last_counted_at: AwareDatetime | None = None


class MovementKind(StrEnum):
    opening_balance = "opening_balance"
    purchase = "purchase"
    purchase_reversal = "purchase_reversal"
    sale = "sale"  # a sold line, exploded by its recipe
    sale_return = "sale_return"  # a void before the kitchen prepared it
    production_in = "production_in"
    production_out = "production_out"
    waste = "waste"
    count_adjustment = "count_adjustment"
    manual_adjustment = "manual_adjustment"


class MovementSource(StrEnum):
    order_line = "order_line"
    purchase = "purchase"
    production = "production"
    waste = "waste"
    stock_count = "count"
    adjustment = "adjustment"


class StockMovement(Model):
    """One row of the ledger. Append-only."""

    id: UUID
    location_id: UUID
    ingredient_id: UUID
    kind: MovementKind
    qty_delta: Qty = Field(description="Signed, in the base unit. A sale is negative.")
    unit_cost: UnitPrice | None = None
    value: Cents | None = Field(default=None, description="Signed: qty_delta x unit_cost.")
    occurred_at: AwareDatetime
    business_date: dt.date
    source: MovementSource
    source_id: UUID
    created_by: UUID | None = Field(
        default=None, description="None for movements the system makes."
    )
    note: Note | None = None


class QtyInUnit(Model):
    qty: Qty
    unit: UnitName


class AdjustmentKind(StrEnum):
    opening_balance = "opening_balance"
    manual_adjustment = "manual_adjustment"


class AdjustmentLine(Model):
    ingredient_id: UUID
    qty: Qty = Field(description="Opening balance: what there is. Manual: the signed change.")
    unit: UnitName


class AdjustmentCreate(Model):
    location_id: UUID
    kind: AdjustmentKind
    lines: list[AdjustmentLine] = Field(min_length=1)
    note: Note | None = None


class AdjustmentResult(Model):
    movements: list[StockMovement]


class ProductionCreate(Model):
    location_id: UUID
    recipe_id: UUID = Field(description="A sub-recipe.")
    produced: QtyInUnit = Field(description="What actually came out, not what the recipe says.")
    produced_at: AwareDatetime | None = None
    note: Note | None = None


class ProductionBatch(Model):
    id: UUID
    location_id: UUID
    recipe_id: UUID
    ingredient_id: UUID = Field(description="The prepared ingredient that was produced.")
    produced_qty: Qty
    expected_qty: Qty
    consumed: list[StockMovement] = Field(
        description="Rows of the stock ledger. Empty for a caller without `costing.read`."
    )
    unit_cost: UnitPrice | None = Field(
        default=None, description="Cost of what was consumed / produced. " + NO_COSTING
    )
    produced_at: AwareDatetime
    created_by: UUID
    note: Note | None = None


# Goods in -----------------------------------------------------------------------------------


class ReceiptCreate(Model):
    """One ingredient arrived: what came and what was paid for all of it."""

    id: UUID | None = Field(
        default=None, description="Client-generated, so a retry is not a duplicate."
    )
    location_id: UUID
    ingredient_id: UUID = Field(description="A bought ingredient, not a prepared one.")
    qty: Qty = Field(description="Above 0.")
    unit: UnitName
    paid: NonNegativeCents = Field(
        description="The total paid. 0 = a gift: stock rises and the cost stays as it was."
    )
    includes_iva: bool = Field(
        default=False,
        description="True: `paid` includes 16 % IVA, which is taken out of the cost.",
    )


# Waste ---------------------------------------------------------------------------------------


class WasteSubjectKind(StrEnum):
    ingredient = "ingredient"
    menu_item = "menu_item"  # a finished dish: exploded by its recipe


class WasteSource(StrEnum):
    erp = "erp"
    pos = "pos"
    void = "void"  # created by the server from a voided, already prepared line


class WasteCreate(Model):
    id: UUID | None = Field(
        default=None, description="Client-generated, so a retry is not a duplicate."
    )
    location_id: UUID
    subject_kind: WasteSubjectKind
    subject_id: UUID
    qty: Qty
    unit: UnitName = Field(description="For a dish: 'pza' (portions).")
    reason_code: Code
    note: Note | None = None
    photo_file_id: UUID | None = None
    occurred_at: AwareDatetime | None = None


class WasteEntry(Model):
    id: UUID
    location_id: UUID
    subject_kind: WasteSubjectKind
    subject_id: UUID
    subject_name: str
    qty: Qty
    unit: UnitName
    reason_code: Code
    note: Note | None = None
    photo_file_id: UUID | None = None
    value: NonNegativeCents | None = Field(
        default=None, description="What it cost, at today's cost. " + NO_COSTING
    )
    occurred_at: AwareDatetime
    business_date: dt.date
    created_by: UUID | None
    source: WasteSource


# Counts --------------------------------------------------------------------------------------


class CountStatus(StrEnum):
    open = "open"
    closed = "closed"


class CountLine(Model):
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    storage_area_id: UUID | None = None
    counted_qty: Qty | None = Field(default=None, description="None = not counted yet.")
    entries: list[QtyInUnit] = Field(default=[], description="As typed: '3 cajas' + '4 pza'.")
    counted_by: UUID | None = None
    counted_at: AwareDatetime | None = None


class CountLineInput(Model):
    ingredient_id: UUID
    entries: list[QtyInUnit] = Field(description="Their sum is the count. [] = clear the line.")

    @model_validator(mode="after")
    def _no_negative(self) -> Self:
        if any(e.qty < 0 for e in self.entries):
            raise ValueError("a counted quantity cannot be negative")
        return self


class CountLinesSave(Model):
    lines: list[CountLineInput] = Field(min_length=1, max_length=500)


class CountCreate(Model):
    location_id: UUID
    storage_area_ids: list[UUID] = Field(default=[], description="[] = the whole location.")
    note: Note | None = None


class QuickCountCreate(Model):
    """A whole count in one step: what is typed replaces what the system says."""

    id: UUID | None = Field(
        default=None, description="Client-generated, so a retry is not a duplicate."
    )
    location_id: UUID
    lines: list[CountLineInput] = Field(
        min_length=1,
        max_length=500,
        description="One per ingredient, with entries. An ingredient not listed is left alone.",
    )


class CountProgress(Model):
    total: int
    counted: int


class Count(Model):
    """A physical count. The expected quantity is frozen when it starts and is not shown to
    the person counting."""

    id: UUID
    location_id: UUID
    storage_area_ids: list[UUID]
    status: CountStatus
    started_at: AwareDatetime
    started_by: UUID
    closed_at: AwareDatetime | None = None
    closed_by: UUID | None = None
    note: Note | None = None
    progress: CountProgress
    lines: list[CountLine]
    version: int


class CountSummary(Model):
    id: UUID
    location_id: UUID
    storage_area_ids: list[UUID]
    status: CountStatus
    started_at: AwareDatetime
    closed_at: AwareDatetime | None = None
    progress: CountProgress
    difference_value: Cents | None = Field(
        default=None, description="Set once the count is closed. " + NO_COSTING
    )


class VarianceLine(Model):
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    storage_area_id: UUID | None = None
    expected_qty: Qty
    counted_qty: Qty
    difference_qty: Qty = Field(description="counted - expected. Negative = missing.")
    unit_cost: UnitPrice | None = None
    difference_value: Cents | None = None
    tolerance_pct: Pct
    over_tolerance: bool
    waste_qty: Qty = Field(description="Waste recorded since the last count (already explained).")


class VarianceGroup(Model):
    storage_area_id: UUID | None
    name: str
    difference_value: Cents
    over_tolerance_value: Cents


class Variance(Model):
    """Theoretical versus real for one closed count."""

    count_id: UUID
    location_id: UUID
    closed_at: AwareDatetime
    expected_value: Cents
    counted_value: Cents
    difference_value: Cents
    over_tolerance_value: Cents = Field(description="Only the differences beyond tolerance.")
    by_area: list[VarianceGroup]
    lines: list[VarianceLine]
