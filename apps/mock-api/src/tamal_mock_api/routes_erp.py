"""The ERP half: inventory, purchasing, costing, finance, reports and alerts."""

import datetime as dt
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile
from fastapi.security import HTTPAuthorizationCredentials

from tamal_contracts import finance as f
from tamal_contracts import inventory as inv
from tamal_contracts import purchasing as pu
from tamal_contracts.catalog import MenuItem
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P
from tamal_mock_api import alerts, costs, demo, ingredient_import, losses, purchasing
from tamal_mock_api.cash_alerts import SeesShifts, scope_cash
from tamal_mock_api.costs import SeesCosts, Spends
from tamal_mock_api.inventory import in_scope
from tamal_mock_api.kit import (
    ApiError,
    CursorParam,
    IdempotencyKey,
    Limit,
    UserAuth,
    crud,
    find,
    forbidden,
    not_found,
    page,
    perm,
    user_bearer,
)
from tamal_mock_api.routes_core import me_of
from tamal_mock_api.state import STATE
from tamal_pos_core import day_sales, day_voids
from tamal_pos_core.context import business_date

router = APIRouter(prefix="/v1", dependencies=[Depends(user_bearer), Depends(in_scope)])
LocationId = Annotated[UUID, Query(description="The location to answer for.")]
OptionalLocation = Annotated[UUID | None, Query(description="None = every location you can see.")]
Start = Annotated[dt.date, Query(description="First business date, inclusive.")]
End = Annotated[dt.date, Query(description="Last business date, inclusive.")]


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


# Ingredients and recipes ---------------------------------------------------------------------

INVENTORY = "Inventory"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
NO_BATCHES_ES = "Las preparaciones no llevan existencias: al vender se descuentan sus ingredientes."

crud(
    router,
    "/storage-areas",
    "storage_area",
    "storage_areas",
    tag=INVENTORY,
    resource=inv.StorageArea,
    create=inv.StorageAreaCreate,
    update=inv.StorageAreaUpdate,
    items=lambda: STATE.inventory.areas,
    read=P.inventory_read,
    write=P.inventory_write,
    what_es="storage area",
    build=lambda b: STATE.inventory.create_area(b),
    once=lambda *a: purchasing.once(STATE.inventory, *a),
)
IMPORT = "/ingredients/import"
_FILE_REFUSED: dict[int | str, dict[str, Any]] = {
    422: {"model": ErrorResponse, "description": "Not the template, or too big."}
}


@router.get(
    f"{IMPORT}/template",
    tags=[INVENTORY],
    summary="The spreadsheet to fill",
    description='An .xlsx with the sheets "Insumos" and "Recetas" and the allowed units.',
    response_class=Response,
    responses={200: {"content": {XLSX: {"schema": {"type": "string", "format": "binary"}}}}},
    **perm(P.inventory_read),
)
def get_import_template() -> Response:
    return Response(
        ingredient_import.template(
            [m.name for m in STATE.full_menu() if m.is_active and not m.off_menu]
        ),
        media_type=XLSX,
    )


@router.post(
    f"{IMPORT}/read",
    tags=[INVENTORY],
    summary="Read a filled spreadsheet",
    description="Answers its rows and what is wrong in them. Saves nothing, the file included.",
    responses=_FILE_REFUSED,
    **perm(P.inventory_write),
)
def read_import(file: Annotated[UploadFile, File(description="The .xlsx.")]) -> inv.ImportCheck:
    return _import_check(ingredient_import.read(file.file.read()))


@router.post(
    f"{IMPORT}/check",
    tags=[INVENTORY],
    summary="Check corrected rows",
    description="The same check as the save. Saves nothing.",
    **perm(P.inventory_write),
)
def check_import(body: inv.ImportDraft) -> inv.ImportCheck:
    return _import_check(body)


@router.post(
    IMPORT,
    tags=[INVENTORY],
    status_code=201,
    summary="Import ingredients and recipes",
    description="All or nothing: with a problem left, nothing is saved (`422`).",
    **perm(P.inventory_write),
)
def create_import(
    body: inv.ImportCreate, idempotency_key: IdempotencyKey = None
) -> inv.ImportResult:
    return ingredient_import.save(STATE.inventory, STATE.full_menu(), body, idempotency_key)


@router.delete(
    f"{IMPORT}/{{id}}",
    tags=[INVENTORY],
    status_code=204,
    summary="Undo an import",
    description="Takes back what it created and the costs it changed. `409` once something of it "
    "was used (stock, a sale, a recipe made or edited later).",
    **perm(P.inventory_write),
)
def undo_import(id: UUID) -> None:
    ingredient_import.undo(STATE.inventory, id)


def _import_check(draft: inv.ImportDraft) -> inv.ImportCheck:
    return ingredient_import.plan(STATE.inventory, STATE.full_menu(), draft).check


crud(
    router,
    "/ingredients",
    "ingredient",
    "ingredients",
    tag=INVENTORY,
    resource=inv.Ingredient,
    create=inv.IngredientCreate,
    update=inv.IngredientUpdate,
    items=lambda: STATE.inventory.listed(),
    read=P.inventory_read,
    write=P.inventory_write,
    what_es="ingredient",
    build=lambda b: STATE.inventory.create(b),
    once=lambda *a: purchasing.once(STATE.inventory, *a),
    patch=lambda old, b: STATE.inventory.update(old, b),
    archive=lambda row: STATE.inventory.archive(row),
    shown=costs.ingredient,
)


@router.get(
    "/ingredients/{id}/price-history",
    tags=["Costing"],
    summary="Price history of an ingredient",
    **perm(P.costing_read),
)
def get_ingredient_price_history(
    id: UUID, limit: Limit = 100, cursor: CursorParam = None
) -> Page[f.IngredientPricePoint]:
    STATE.inventory.ingredient(id)
    return page([*demo.PRICE_HISTORY, *STATE.inventory.price_points(id)], limit, cursor)


_RECIPES_ARE_COSTING = "Recipes are costing data: their quantities and costs need `costing.read`."


@router.get(
    "/recipes",
    tags=[INVENTORY],
    summary="List recipes",
    description=_RECIPES_ARE_COSTING,
    **perm(P.costing_read),
)
def list_recipes(
    target_kind: Annotated[inv.RecipeTargetKind | None, Query()] = None,
    target_id: Annotated[UUID | None, Query()] = None,
    as_of: Annotated[
        dt.date | None, Query(description="The version in effect that day. None = today.")
    ] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.Recipe]:
    held = STATE.inventory
    rows = [held.shown(r) for r in held.recipes.values()]
    rows = [r for r in rows if target_kind is None or r.target_kind is target_kind]
    return page([r for r in rows if target_id is None or r.target_id == target_id], limit, cursor)


@router.get(
    "/recipes/{id}",
    tags=[INVENTORY],
    summary="Read a recipe",
    description=_RECIPES_ARE_COSTING,
    **perm(P.costing_read),
)
def get_recipe(id: UUID) -> inv.Recipe:
    held = STATE.inventory
    return held.shown(find(list(held.recipes.values()), id, "recipe"))


@router.post(
    "/recipes",
    tags=[INVENTORY],
    status_code=201,
    summary="Create a recipe or a new version of one",
    description="Past sales keep the version they were sold with. A recipe that contains itself "
    "is refused (422).",
    **perm(P.inventory_write),
)
def upsert_recipe(body: inv.RecipeUpsert, idempotency_key: IdempotencyKey = None) -> inv.Recipe:
    held = STATE.inventory
    if body.target_kind is inv.RecipeTargetKind.ingredient:
        name = held.ingredient(body.target_id).name
    else:
        name = _dish_name(body.target_id)
    return held.save_recipe(body, name)


def _dish_name(id: UUID) -> str:
    if id == demo.UNCATEGORIZED_DISH_ID:  # only the costing routes list it
        return "Platillo del día"
    return find(STATE.full_menu(), id, "menu item").name


# Stock ---------------------------------------------------------------------------------------


@router.get(
    "/inventory/stock",
    tags=[INVENTORY],
    summary="What should be on the shelf",
    description="Theoretical stock: the sum of the ledger, valued at today's cost. "
    "`unit_cost` and `value` are null for a caller without `costing.read`.",
    **perm(P.inventory_read),
)
def list_stock(
    location_id: LocationId,
    sees_costs: SeesCosts,
    storage_area_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[inv.StockStatus | None, Query()] = None,
    limit: Limit = 200,
    cursor: CursorParam = None,
) -> Page[inv.StockItem]:
    rows = [s for s in STATE.inventory.stock() if status is None or s.status is status]
    rows = [s for s in rows if storage_area_id is None or s.storage_area_id == storage_area_id]
    return page([costs.stock_item(s, sees_costs) for s in rows], limit, cursor)


@router.get(
    "/inventory/movements",
    tags=[INVENTORY],
    summary="The stock ledger",
    description="Costing data: besides its money, a sale's or a dish's waste movements add up "
    "to the recipe. The kitchen reads stock on hand in `GET /v1/inventory/stock`.",
    **perm(P.costing_read),
)
def list_stock_movements(
    location_id: LocationId,
    ingredient_id: Annotated[UUID | None, Query()] = None,
    kind: Annotated[inv.MovementKind | None, Query()] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    newest_first: Annotated[
        bool, Query(description="The last to happen first. By default, as they were written.")
    ] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.StockMovement]:
    rows = [
        m
        for m in STATE.inventory.movements
        if ingredient_id in (None, m.ingredient_id)
        and kind in (None, m.kind)
        and (start is None or m.business_date >= start)
        and (end is None or m.business_date <= end)
    ]
    if newest_first:
        rows.sort(key=lambda m: (m.occurred_at, m.id), reverse=True)
    return page(rows, limit, cursor)


@router.post(
    "/inventory/adjustments",
    tags=[INVENTORY],
    status_code=201,
    summary="Opening balance or a manual adjustment",
    **perm(P.inventory_write),
)
def create_stock_adjustment(
    body: inv.AdjustmentCreate, idempotency_key: IdempotencyKey = None
) -> inv.AdjustmentResult:
    held = STATE.inventory
    said = f"adjustment {body.model_dump_json()}"
    return purchasing.once(held, idempotency_key, said, lambda: held.adjust(body))


@router.get(
    "/inventory/production",
    tags=[INVENTORY],
    summary="List production batches",
    description="For a caller without `costing.read`, `unit_cost` is null and `consumed` "
    "(rows of the stock ledger) is empty.",
    **perm(P.inventory_read),
)
def list_production_batches(
    location_id: LocationId, sees_costs: SeesCosts, limit: Limit = 50, cursor: CursorParam = None
) -> Page[inv.ProductionBatch]:
    return page([costs.production_batch(demo.PRODUCTION, sees_costs)], limit, cursor)


@router.post(
    "/inventory/production",
    tags=[INVENTORY],
    status_code=201,
    summary="Record a production batch",
    description="Always `409`: a preparation has no stock of its own. Selling a dish deducts the "
    "ingredients of its preparations, so a batch would take them out twice.",
    **perm(P.inventory_write),
)
def create_production_batch(
    body: inv.ProductionCreate, sees_costs: SeesCosts, idempotency_key: IdempotencyKey = None
) -> inv.ProductionBatch:
    raise ApiError(409, ErrorCode.conflict, "a preparation has no stock of its own", NO_BATCHES_ES)


@router.post(
    "/inventory/receipts",
    tags=[INVENTORY],
    status_code=201,
    summary="Goods in",
    description="Saved as a confirmed purchase of one line: stock rises and the ingredient's cost "
    "becomes what was paid, without IVA, over the quantity. Undo it with "
    "`POST /v1/purchases/{id}/reverse`.",
    **perm(P.purchasing_write),
)
def create_receipt(body: inv.ReceiptCreate, idempotency_key: IdempotencyKey = None) -> pu.Purchase:
    held, said = STATE.inventory, f"receipt {body.model_dump_json()}"
    return purchasing.once(held, idempotency_key, said, lambda: held.receive(body))


_WASTE_VALUE = "`value` is null for a caller without `costing.read`."


@router.get(
    "/inventory/waste",
    tags=[INVENTORY],
    summary="List waste",
    description=_WASTE_VALUE,
    **perm(P.inventory_read),
)
def list_waste(
    location_id: LocationId,
    sees_costs: SeesCosts,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.WasteEntry]:
    return page([costs.waste_entry(w, sees_costs) for w in STATE.inventory.waste], limit, cursor)


@router.post(
    "/inventory/waste",
    tags=[INVENTORY],
    status_code=201,
    summary="Record waste",
    description="Of an ingredient, a preparation or a finished dish; the last two are deducted by "
    "their ingredients. Valued at today's cost. " + _WASTE_VALUE,
    **perm(P.inventory_waste),
)
def create_waste(
    body: inv.WasteCreate, sees_costs: SeesCosts, idempotency_key: IdempotencyKey = None
) -> inv.WasteEntry:
    dish = body.subject_kind is inv.WasteSubjectKind.menu_item
    name = _dish_name(body.subject_id) if dish else None
    return costs.waste_entry(STATE.inventory.throw_away(body, name), sees_costs)


@router.delete(
    "/inventory/waste/{id}",
    tags=[INVENTORY],
    status_code=204,
    summary="Undo waste",
    description="Puts the stock back and removes the entry. Only one recorded in the back office: "
    "the waste of a voided line follows its order (`409`).",
    **perm(P.inventory_waste),
)
def undo_waste(id: UUID) -> None:
    STATE.inventory.undo_waste(id)


# Counts --------------------------------------------------------------------------------------


def _count_summary(count: inv.Count) -> inv.CountSummary:
    return inv.CountSummary(
        id=count.id,
        location_id=count.location_id,
        storage_area_ids=count.storage_area_ids,
        status=count.status,
        started_at=count.started_at,
        closed_at=count.closed_at,
        progress=count.progress,
        difference_value=STATE.inventory.variance(count.id).difference_value,
    )


def _count(id: UUID) -> inv.Count:
    return find(list(STATE.inventory.counts.values()), id, "count")


@router.get(
    "/inventory/counts",
    tags=[INVENTORY],
    summary="List physical counts",
    description="`difference_value` is null for a caller without `costing.read`.",
    **perm(P.inventory_count),
)
def list_counts(
    location_id: LocationId,
    sees_costs: SeesCosts,
    status: Annotated[inv.CountStatus | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[inv.CountSummary]:
    rows = [
        c
        for c in STATE.inventory.counts.values()
        if c.location_id == location_id and status in (None, c.status)
    ]
    rows.sort(key=lambda c: c.started_at, reverse=True)
    return page([costs.count_summary(_count_summary(c), sees_costs) for c in rows], limit, cursor)


@router.post(
    "/inventory/counts",
    tags=[INVENTORY],
    status_code=201,
    summary="Start a physical count",
    description="Freezes the expected quantity of every ingredient in the chosen storage areas.",
    **perm(P.inventory_count),
)
def start_count(body: inv.CountCreate, idempotency_key: IdempotencyKey = None) -> inv.Count:
    done = demo.count()
    lines = [
        x.model_copy(
            update={"counted_qty": None, "entries": [], "counted_by": None, "counted_at": None}
        )
        for x in done.lines
    ]
    return done.model_copy(
        update={
            "id": uuid4(),
            "status": inv.CountStatus.open,
            "closed_at": None,
            "closed_by": None,
            "storage_area_ids": body.storage_area_ids,
            "lines": lines,
            "version": 1,
            "progress": inv.CountProgress(total=len(lines), counted=0),
        }
    )


@router.post(
    "/inventory/quick-counts",
    tags=[INVENTORY],
    status_code=201,
    summary="Count in one step",
    description="Saves and closes a count: stock becomes what was typed. The expected quantity is "
    "the stock at that moment.",
    **perm(P.inventory_write),
)
def create_quick_count(
    body: inv.QuickCountCreate, idempotency_key: IdempotencyKey = None
) -> inv.Count:
    return STATE.inventory.count_now(body)


@router.delete(
    "/inventory/counts/{id}",
    tags=[INVENTORY],
    status_code=204,
    summary="Undo a closed count",
    description="Takes back exactly what the count added or removed, on the count's own day.",
    **perm(P.inventory_write),
)
def undo_count(id: UUID) -> None:
    STATE.inventory.undo_count(id)


@router.get(
    "/inventory/counts/{id}",
    tags=[INVENTORY],
    summary="Read a count",
    description="Never includes the expected quantity: the person counting must not see it.",
    **perm(P.inventory_count),
)
def get_count(id: UUID) -> inv.Count:
    return _count(id)


@router.put(
    "/inventory/counts/{id}/lines",
    tags=[INVENTORY],
    summary="Save counted quantities",
    description="Send lines as they are typed. Sending a line again replaces it.",
    **perm(P.inventory_count),
)
def save_count_lines(id: UUID, body: inv.CountLinesSave) -> inv.Count:
    return _count(id)


@router.post(
    "/inventory/counts/{id}/close",
    tags=[INVENTORY],
    summary="Close a count",
    description="Writes adjustment movements so stock equals what was counted, and returns "
    "the variance. Lines that were not counted are left alone.",
    **perm(P.inventory_write),
)
def close_count(id: UUID) -> inv.Variance:
    return STATE.inventory.variance(id)


@router.get(
    "/inventory/counts/{id}/variance",
    tags=[INVENTORY],
    summary="Theoretical versus real",
    description="Costing data: what the count expected and what the difference is worth. The "
    "person counting never sees the expected quantity. Read through `count_variance`, which "
    "answers only `costing.read`, in the caller's tenant and locations (the expected "
    "quantities and their unit cost are `costing.read` too, so a PIN session never reads them).",
    **perm(P.costing_read),
)
def get_count_variance(id: UUID) -> inv.Variance:
    return STATE.inventory.variance(id)


# Purchasing ----------------------------------------------------------------------------------

PURCHASING = "Purchasing"


def _new_supplier(body: pu.SupplierCreate) -> pu.Supplier:
    row = pu.Supplier(id=uuid4(), version=1, **body.model_dump())
    purchasing.own_name(STATE.inventory.suppliers, row)
    return STATE.inventory.create_supplier(body)


def _may_write_suppliers(auth: HTTPAuthorizationCredentials | None) -> None:
    """TM-2223, as the real API: a supplier is written only with `purchasing.write`."""
    if P.purchasing_write not in me_of(auth.credentials if auth else "").permissions:
        raise forbidden()


crud(
    router,
    "/suppliers",
    "supplier",
    "suppliers",
    tag=PURCHASING,
    resource=pu.Supplier,
    create=pu.SupplierCreate,
    update=pu.SupplierUpdate,
    items=lambda: STATE.inventory.suppliers,
    read=P.purchasing_read,
    write=P.purchasing_write,
    guard=_may_write_suppliers,
    settle=lambda _, row: purchasing.own_name(STATE.inventory.suppliers, row),
    changed=lambda row: STATE.inventory.keep_supplier(row),
    archive=lambda row: STATE.inventory.keep_supplier(row.model_copy(update={"is_active": False})),
    what_es="supplier",
    build=_new_supplier,
    once=lambda *a: purchasing.once(STATE.inventory, *a),
)


@router.get("/purchases", tags=[PURCHASING], summary="List purchases", **perm(P.purchasing_read))
def list_purchases(
    location_id: OptionalLocation = None,
    status: Annotated[pu.PurchaseStatus | None, Query()] = None,
    supplier_id: Annotated[UUID | None, Query()] = None,
    deliveries_for: Annotated[
        UUID | None,
        Query(
            description="An invoice: only what was typed by hand of an order, still stands, and "
            "may be its goods. Of its location, and of its supplier or of an order that names none."
        ),
    ] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[pu.PurchaseSummary]:
    held = STATE.inventory
    rows = [
        x
        for x in purchasing.summaries(held)
        if status in (None, x.status)
        and location_id in (None, x.location_id)
        and supplier_id in (None, x.supplier_id)
        and (deliveries_for is None or purchasing.may_be(held, x.id, deliveries_for))
        and (start is None or x.document_date >= start)
        and (end is None or x.document_date <= end)
    ]
    return page(rows, limit, cursor)


@router.post(
    "/purchases",
    tags=[PURCHASING],
    status_code=201,
    summary="Create a draft purchase",
    **perm(P.purchasing_write),
)
def create_purchase(body: pu.PurchaseCreate, idempotency_key: IdempotencyKey = None) -> pu.Purchase:
    return demo.PURCHASES[1].model_copy(update={"id": uuid4(), "capture": pu.CaptureMethod.manual})


@router.get(
    "/purchases/{id}", tags=[PURCHASING], summary="Read a purchase", **perm(P.purchasing_read)
)
def get_purchase(id: UUID, spends: Spends) -> pu.Purchase:
    return purchasing.shown(STATE.inventory, id, spends)


@router.patch(
    "/purchases/{id}",
    tags=[PURCHASING],
    summary="Edit a draft purchase",
    description="Drafts only (409 otherwise). This is where a person matches lines to ingredients.",
    **perm(P.purchasing_write),
)
def update_purchase(id: UUID, body: pu.PurchaseUpdate) -> pu.Purchase:
    purchase = find(demo.PURCHASES, id, "purchase")
    return purchase.model_copy(update={"version": purchase.version + 1})


@router.post(
    "/purchases/{id}/confirm",
    tags=[PURCHASING],
    summary="Confirm a purchase",
    description="Adds stock, records the new ingredient prices and recosts the affected dishes. "
    "`body` says what each line is; without it every line must be matched (409 otherwise). A line "
    "that is an expense makes one, without IVA. Confirming twice does nothing. The purchases in "
    "`same_goods` are cancelled with it, or only the part that this invoice brings, and what it "
    "brings of `purchase_order` counts as received: all of it is saved, or nothing.",
    **perm(P.purchasing_write),
)
def confirm_purchase(
    id: UUID, spends: Spends, body: pu.PurchaseConfirm | None = None
) -> pu.Purchase:
    if body and not spends and any(x.expense_category_id for x in body.lines):
        raise forbidden()
    return purchasing.confirm(STATE.inventory, id, body)


@router.post(
    "/purchases/{id}/reverse",
    tags=[PURCHASING],
    summary="Reverse a confirmed purchase",
    description="Creates a reversing document that takes the stock back out. The original stays, "
    "its costs go back and the expenses it made are removed. Its invoice can be imported again.",
    **perm(P.purchasing_write),
)
def reverse_purchase(id: UUID, spends: Spends) -> pu.Purchase:
    if not spends and STATE.inventory.expenses_of(id):
        raise forbidden()
    return STATE.inventory.reverse(id)


@router.post(
    "/purchases/import/cfdi",
    tags=[PURCHASING],
    status_code=201,
    summary="Turn a supplier's CFDI XML into a draft purchase",
    description="Lines are matched with what earlier invoices of the supplier taught. Importing "
    "again an invoice that is still a draft answers that draft; one already saved answers it with "
    "`already_saved`. Drafts move nothing.",
    **perm(P.purchasing_write),
)
def import_purchase_cfdi(
    location_id: Annotated[UUID, Form()],
    file: Annotated[UploadFile, File(description="CFDI 4.0 XML")],
    spends: Spends,
) -> pu.PurchaseImportResult:
    data = file.file.read(purchasing.MAX_BYTES + 1)
    return purchasing.read(STATE.inventory, data, location_id, spends)


@router.post(
    "/purchases/import/photo",
    tags=[PURCHASING],
    status_code=201,
    summary="Turn a photo of a supplier note into a draft purchase",
    description="Counts against the plan's monthly cap (`plan_limit_reached` when it is used up).",
    **perm(P.purchasing_write),
)
def import_purchase_photo(
    location_id: Annotated[UUID, Form()],
    file: Annotated[UploadFile, File(description="JPEG, PNG or PDF")],
    supplier_id: Annotated[UUID | None, Form()] = None,
) -> pu.PurchaseImportResult:
    draft = demo.PURCHASES[1].model_copy(
        update={"id": uuid4(), "capture": pu.CaptureMethod.photo, "cfdi_uuid": None}
    )
    usage = demo.CAPTURE_USAGE.model_copy(update={"used": demo.CAPTURE_USAGE.used + 1})
    return pu.PurchaseImportResult(purchase=draft, usage=usage, warnings=[])


@router.get(
    "/purchasing/capture-usage",
    tags=[PURCHASING],
    summary="Photo captures used this month",
    **perm(P.purchasing_read),
)
def get_capture_usage() -> pu.CaptureUsage:
    return demo.CAPTURE_USAGE


@router.get(
    "/purchasing/reorder-suggestions",
    tags=[PURCHASING],
    summary="What to order, grouped by supplier",
    description="Every ingredient under its minimum, with the quantity that takes it to its "
    "maximum once what is on order comes; one that needs no more is left out.",
    **perm(P.purchasing_read),
)
def get_reorder_suggestions(location_id: LocationId) -> pu.ReorderSuggestions:
    return purchasing.reorder(STATE.inventory, location_id)


@router.get(
    "/purchase-orders",
    tags=[PURCHASING],
    summary="List purchase orders",
    description="The newest first.",
    **perm(P.purchasing_read),
)
def list_purchase_orders(
    location_id: OptionalLocation = None,
    status: Annotated[pu.PurchaseOrderStatus | None, Query()] = None,
    supplier_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[pu.PurchaseOrder]:
    held = STATE.inventory
    rows = [
        x
        for x in (purchasing.order_shown(held, id) for id in reversed(held.orders))
        if status in (None, x.status)
        and location_id in (None, x.location_id)
        and supplier_id in (None, x.supplier_id)
    ]
    return page(rows, limit, cursor)


@router.post(
    "/purchase-orders",
    tags=[PURCHASING],
    status_code=201,
    summary="Save a purchase order",
    description="Only saves what was asked for: it is not sent to the supplier, and it moves no "
    "stock, no cost and no expense.",
    **perm(P.purchasing_write),
)
def create_purchase_order(
    body: pu.PurchaseOrderCreate, idempotency_key: IdempotencyKey = None
) -> pu.PurchaseOrder:
    held, said = STATE.inventory, body.model_dump_json()
    return purchasing.once(held, idempotency_key, said, lambda: purchasing.order(held, body))


@router.get(
    "/purchase-orders/{id}",
    tags=[PURCHASING],
    summary="Read a purchase order",
    **perm(P.purchasing_read),
)
def get_purchase_order(id: UUID) -> pu.PurchaseOrder:
    return purchasing.order_shown(STATE.inventory, id)


@router.post(
    "/purchase-orders/{id}/receipts",
    tags=[PURCHASING],
    status_code=201,
    summary="Receive a delivery of an order",
    description="Saved as a confirmed purchase: stock rises and each ingredient's cost becomes "
    "what was paid, without IVA, over the quantity. More than what was ordered can come. An order "
    "with nothing pending takes no more (`409`). Undo it with `POST /v1/purchases/{id}/reverse`.",
    **perm(P.purchasing_write),
)
def receive_purchase_order(
    id: UUID, body: pu.PurchaseOrderReceipt, idempotency_key: IdempotencyKey = None
) -> pu.Purchase:
    held, said = STATE.inventory, f"{id} {body.model_dump_json()}"
    return purchasing.once(held, idempotency_key, said, lambda: purchasing.deliver(held, id, body))


@router.post(
    "/purchase-orders/{id}/cancel",
    tags=[PURCHASING],
    summary="Cancel what is pending of an order",
    description="What came stays, with its purchases. Cancelling twice does nothing; an order that "
    "came whole has nothing to cancel (`409`).",
    **perm(P.purchasing_write),
)
def cancel_purchase_order(id: UUID) -> pu.PurchaseOrder:
    return purchasing.cancel_order(STATE.inventory, id)


# Costing -------------------------------------------------------------------------------------


def _made_dishes() -> dict[UUID, MenuItem]:
    """The dishes created since the mock started that are on the menu (never "Fuera de menú")."""
    return {
        m.id: m
        for m in STATE.full_menu()
        if m.id not in demo.ITEM and m.is_active and not m.off_menu
    }


def _dish_costs(category_id: UUID | None = None) -> list[f.DishCost]:
    made = _made_dishes()
    rows = demo.dish_costs(category_id, lambda m: STATE.target_of(m.id)) + [
        demo.dish_at_cost(m, None, STATE.target_of(m.id))
        for m in made.values()
        if category_id is None or m.category_id == category_id
    ]
    items = demo.ITEM | made
    return [STATE.inventory.dish_cost(r.menu_item_id, r, items.get(r.menu_item_id)) for r in rows]


@router.get(
    "/costing/dishes",
    tags=["Costing"],
    summary="Cost, food cost % and margin of every dish",
    **perm(P.costing_read),
)
def list_dish_costs(
    location_id: LocationId,
    category_id: Annotated[UUID | None, Query()] = None,
    over_target: Annotated[
        bool | None, Query(description="Only dishes above the target food cost.")
    ] = None,
    limit: Limit = 200,
    cursor: CursorParam = None,
) -> Page[f.DishCost]:
    rows = _dish_costs(category_id)
    return page(
        [r for r in rows if over_target is None or r.over_target is over_target], limit, cursor
    )


@router.get(
    "/costing/dishes/{menu_item_id}",
    tags=["Costing"],
    summary="Where a dish's cost comes from",
    **perm(P.costing_read),
)
def get_dish_cost(
    menu_item_id: UUID,
    location_id: LocationId,
    as_of: Annotated[dt.date | None, Query(description="None = today.")] = None,
) -> f.DishCostDetail:
    made = _made_dishes().get(menu_item_id)
    if made is not None:
        bare = demo.dish_at_cost(made, None, STATE.target_of(made.id))
        detail = f.DishCostDetail(**bare.model_dump(), as_of=demo.TODAY, components=[])
        return STATE.inventory.dish_detail(detail, made)
    found = demo.dish_cost_detail_of(menu_item_id, lambda m: STATE.target_of(m.id))
    if found is None:
        raise not_found("menu item")
    return STATE.inventory.dish_detail(found, demo.ITEM.get(menu_item_id))


# Finance -------------------------------------------------------------------------------------

FINANCE = "Finance"


crud(
    router,
    "/finance/expense-categories",
    "expense_category",
    "expense_categories",
    tag=FINANCE,
    resource=f.ExpenseCategory,
    create=f.ExpenseCategoryCreate,
    update=f.ExpenseCategoryUpdate,
    items=lambda: STATE.inventory.categories,
    read=P.finance_read,
    write=P.finance_write,
    what_es="expense category",
    build=lambda b: STATE.inventory.create_category(b),
    patch=lambda old, body: STATE.inventory.edit_category(old, body),
    once=lambda *a: purchasing.once(STATE.inventory, *a),
)


def _location(location_id: UUID | None) -> None:
    if location_id is not None and location_id != demo.LOC:
        raise not_found("location")


def _in_order(start: dt.date | None, end: dt.date | None) -> None:
    if start is not None and end is not None and start > end:
        raise ApiError(
            422, ErrorCode.validation_error, "start is after end",
            "La fecha de inicio no puede ser después de la fecha final.",
        )  # fmt: skip


@router.get(
    "/finance/expenses",
    name="list_expenses",
    tags=[FINANCE],
    summary="List expenses",
    description="Filters are optional and work with the cursor. `start` and `end` are on the"
    " business date, inclusive.",
    **perm(P.finance_read),
)
def list_expenses(
    include_inactive: Annotated[bool, Query(description="Also return archived rows.")] = False,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date, inclusive.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date, inclusive.")] = None,
    category_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.Expense]:
    _location(location_id)
    _in_order(start, end)
    rows = [
        e
        for e in STATE.inventory.expenses
        if (start is None or e.business_date >= start)
        and (end is None or e.business_date <= end)
        and (category_id is None or e.category_id == category_id)
    ]
    return page(rows, limit, cursor)


@router.get(
    "/finance/recurring-expenses",
    name="list_recurring_expenses",
    tags=[FINANCE],
    summary="List recurring expenses",
    description="`active_on` gives the ones running that day (`starts_on` <= day and no end or"
    " `ends_on` >= day).",
    **perm(P.finance_read),
)
def list_recurring_expenses(
    include_inactive: Annotated[bool, Query(description="Also return archived rows.")] = False,
    location_id: Annotated[UUID | None, Query()] = None,
    active_on: Annotated[dt.date | None, Query(description="Running on this date.")] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.RecurringExpense]:
    _location(location_id)
    rows = [
        r
        for r in demo.RECURRING
        if active_on is None
        or (r.starts_on <= active_on and (r.ends_on is None or r.ends_on >= active_on))
    ]
    return page(rows, limit, cursor)


@router.get(
    "/finance/card-terminals",
    name="list_card_terminals",
    tags=[FINANCE],
    summary="List card terminals",
    **perm(P.finance_read),
)
def list_card_terminals(
    include_inactive: Annotated[bool, Query(description="Also return ended ones.")] = False,
    location_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.CardTerminal]:
    _location(location_id)
    rows = [
        t
        for t in STATE.card_terminals
        if include_inactive or t.ends_on is None or t.ends_on >= demo.TODAY
    ]
    return page(rows, limit, cursor)


@router.get(
    "/finance/payroll",
    name="list_payroll_entries",
    tags=[FINANCE],
    summary="List payroll entries",
    description="`start` and `end` keep the entries that touch the range.",
    **perm(P.finance_read),
)
def list_payroll_entries(
    include_inactive: Annotated[bool, Query(description="Also return archived rows.")] = False,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="Entries that end on or after it.")] = None,
    end: Annotated[dt.date | None, Query(description="Entries that start on or before it.")] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.PayrollEntry]:
    _location(location_id)
    _in_order(start, end)
    rows = [
        p
        for p in demo.PAYROLL
        if (end is None or p.period_start <= end) and (start is None or p.period_end >= start)
    ]
    return page(rows, limit, cursor)


crud(
    router,
    "/finance/expenses",
    "expense",
    "expenses",
    tag=FINANCE,
    resource=f.Expense,
    create=f.ExpenseCreate,
    update=f.ExpenseUpdate,
    items=lambda: STATE.inventory.expenses,
    changed=lambda row: STATE.inventory.edit_expense(row),
    read=P.finance_read,
    write=P.finance_write,
    listed=False,
    what_es="expense",
    build=lambda b: STATE.inventory.create_expense(b),
    patch=lambda old, body: STATE.inventory.patch_expense(old, body),
)
crud(
    router,
    "/finance/recurring-expenses",
    "recurring_expense",
    "recurring_expenses",
    tag=FINANCE,
    resource=f.RecurringExpense,
    create=f.RecurringExpenseCreate,
    update=f.RecurringExpenseUpdate,
    items=lambda: demo.RECURRING,
    read=P.finance_read,
    write=P.finance_write,
    listed=False,
    what_es="recurring expense",
    build=lambda b: f.RecurringExpense(id=uuid4(), version=1, **b.model_dump()),
)
crud(
    router,
    "/finance/card-terminals",
    "card_terminal",
    "card_terminals",
    tag=FINANCE,
    resource=f.CardTerminal,
    create=f.CardTerminalCreate,
    update=f.CardTerminalUpdate,
    items=lambda: STATE.card_terminals,
    read=P.finance_read,
    write=P.settings_manage,
    listed=False,
    can_delete=False,
    can_read=False,
    what_es="card terminal",
    changed=lambda row: STATE.change_card_terminal(row),
    build=lambda b: STATE.save_card_terminal(
        f.CardTerminal(id=uuid4(), version=1, **b.model_dump())
    ),
)
crud(
    router,
    "/finance/payroll",
    "payroll_entry",
    "payroll_entries",
    tag=FINANCE,
    resource=f.PayrollEntry,
    create=f.PayrollEntryCreate,
    update=f.PayrollEntryUpdate,
    items=lambda: demo.PAYROLL,
    read=P.finance_read,
    write=P.finance_write,
    listed=False,
    what_es="payroll entry",
    build=lambda b: f.PayrollEntry(id=uuid4(), version=1, **b.model_dump()),
)


@router.get(
    "/finance/income-statement",
    tags=[FINANCE],
    summary="Real profit for a period",
    description="Sales - cost of goods - expenses - payroll - card fees. Every period says how "
    "much to trust it (`quality`).",
    **perm(P.finance_read),
)
def get_income_statement(
    start: Start,
    end: End,
    location_id: OptionalLocation = None,
    granularity: Annotated[f.Granularity, Query()] = f.Granularity.total,
) -> f.IncomeStatement:
    return demo.income_statement(granularity, start, end)


@router.get(
    "/finance/sales-goals",
    tags=[FINANCE],
    summary="List the sales goals by branch and weekday",
    **perm(P.finance_read),
)
def list_sales_goals(
    location_id: OptionalLocation = None, limit: Limit = 100, cursor: CursorParam = None
) -> Page[f.SalesGoalWeek]:
    rows = [w for w in demo.SALES_GOALS if location_id in (None, w.location_id)]
    return page(rows, limit, cursor)


@router.put(
    "/finance/sales-goals/{location_id}",
    tags=[FINANCE],
    summary="Replace a branch's sales goals",
    **perm(P.finance_write),
)
def replace_sales_goals(location_id: UUID, body: f.SalesGoalWeekPut) -> f.SalesGoalWeek:
    # the mock stores nothing: it echoes the week it would have saved
    if location_id not in [w.location_id for w in demo.SALES_GOALS]:
        raise not_found("location")
    return f.SalesGoalWeek(
        location_id=location_id, goals=sorted(body.goals, key=lambda g: g.weekday)
    )


# Reports and alerts --------------------------------------------------------------------------


@router.get(
    "/reports/dashboard",
    tags=["Reports"],
    summary="The owner's home screen in one call",
    description="Needs `finance.read`: it shows profit.",
    **perm(P.finance_read),
)
def get_dashboard(start: Start, end: End, location_id: OptionalLocation = None) -> f.Dashboard:
    told = alerts.refresh(STATE.inventory, _dish_costs(), scope_cash())
    waiting = sum(a.status is f.AlertStatus.open for a in told)
    return demo.dashboard().model_copy(  # TM-1111: the asked range
        update={"start": start, "end": end, "open_alerts": waiting}
    )


@router.get(
    "/reports/losses",
    tags=["Reports"],
    summary="Money lost: missing in counts, wasted, and paid over the cost before a rise",
    description="Each peso once. Needs `finance.read` and, for the costs of its lines, "
    "`costing.read`. `total` is null while no location closed a count in these days.",
    **perm(P.finance_read),
)
def get_losses(start: Start, end: End, location_id: OptionalLocation = None) -> f.LossReport:
    _location(location_id)
    _in_order(start, end)
    return losses.report(STATE.inventory, start, end, location_id)


@router.get(
    "/reports/sales",
    tags=["Reports"],
    summary="Sales grouped one way",
    description="Needs `reports.read` (an owner, an admin, a manager, also in a PIN session; "
    "support): anyone else is `403`. Since v0.182.0 (#1757, proposed, recommended default "
    '"ventas-hoy"): `start` and `end` go together, or neither: then the days are the '
    "location's business day now (the server's clock, the location's time zone and "
    "`business_day_cutoff`, the corte's boundary), and the answer's `start` and `end` name it. "
    "For `hour`, `staff`, `payment_method` and `item`, a caller who can see more than one "
    "location names one (`location_id`, else `422`). `group_by` "
    "`hour`, `staff`, `payment_method` and `item` are worked out from the POS bills of those "
    "business days (`tamal_pos_core.day_sales`): a closed bill's total (no tip), less what a "
    "guest left without paying (#1994, `walked_out`: counted apart on the total), is a sale, "
    "`hour` keys each by the local hour it closed (`2026-12-27T23:00`, label `23:00`), `staff` "
    "by the waiter who held the table at each payment (key the person's id, label the name), "
    "with `tickets` the bills each one closed and `tips` each one's tips. Since TM-1859 (#1859, "
    'proposed, recommended default "mas-vendido"), `item` keys each dish by its menu item (label '
    "the name its latest line was sold under), `units` the units paid for (voided, courtesy and "
    "refunded units out) and `net_sales` what they sold for, most units first, then the most "
    "money; the total's `dish_refunds` is what dish refunds gave back of those bills, so the "
    "rows' `net_sales` plus it make the total's. Rows carry no voids; the total does, and on "
    "a day one shift sold the total is its corte's. Since TM-2030 (proposed), for `hour` and "
    "`staff` the total and each row also carry `dish_refunds`: what the dish refunds made on "
    "those days gave back (the corte's rule, a dish refunded today of a bill up to 7 days old "
    "included), in the local hour of the refund and off the waiter who held the table when "
    "the payment it gives back was taken; `net_sales - dish_refunds` is the corte's \"Venta "
    "neta (con IVA)\" and the rows add up to the total's. TM-2237 extends this to `item` with "
    "`item_refunds_by_date=true` and to `payment_method` (up to 7 days). The latter groups by "
    "payment method, with tips separate, each bill counted once per method its standing payments "
    "name and once in the total. `unpaid` has any unpaid balance and the $0 bills that no "
    "standing payment names. TM-2238 adds `day`, up to 366 days: one row for each business date "
    "from `start` to `end`, days with nothing too (key and label the date), each what the report "
    "of that day alone totals, without its voids.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
        422: {"model": ErrorResponse, "description": "`validation_error`."},
    },
    **perm(P.reports_read),
)
def get_sales_report(
    auth: UserAuth,
    group_by: Annotated[f.SalesGroupBy, Query()],
    start: Annotated[
        dt.date | None,
        Query(description="First business date, inclusive. Left out with `end`: today."),
    ] = None,
    end: Annotated[
        dt.date | None,
        Query(description="Last business date, inclusive. Left out with `start`: today."),
    ] = None,
    location_id: OptionalLocation = None,
    item_refunds_by_date: Annotated[
        bool,
        Query(
            description="For item, report refunds on their business date separately "
            "from sales. Default keeps the tablet ranking. Other groupings ignore this flag."
        ),
    ] = False,
) -> f.SalesReport:
    me = me_of(auth.credentials if auth else "")
    if P.reports_read not in me.permissions:
        raise forbidden()
    if (start is None) != (end is None):
        raise ApiError(
            422, ErrorCode.validation_error, "Send start and end together, or neither.",
            "Indica las dos fechas, o ninguna para hoy.",
            details=[ErrorDetail(field="start" if start is None else "end", message="refused")],
        )  # fmt: skip
    if group_by not in day_sales.GROUPS:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "Only day, hour, staff, item and payment_method are grouped on this server for now.",
            "Por ahora solo se agrupa por día, por hora, por mesero, por platillo o por forma "
            "de pago.",
            details=[ErrorDetail(field="group_by", message="refused")],
        )
    if location_id is not None and location_id != demo.LOC:
        raise not_found("location")
    location = STATE.location[1]
    if start is None or end is None:
        start = end = business_date(_now(), location.timezone, location.business_day_cutoff)
    most = day_sales.MAX_DAYS_BY_DAY if group_by is f.SalesGroupBy.day else 7
    if end < start or (end - start).days >= most:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            f"The days must be in order and at most {most}.",
            f"Pide de 1 a {most} días, la fecha final después de la inicial.",
            details=[ErrorDetail(field="end", message="refused")],
        )
    rows, total = day_sales.day_sales(
        (order for _, order in STATE.orders.values() if order.location_id == demo.LOC),
        item_refunds_by_date=item_refunds_by_date,
        group_by=group_by,
        start=start,
        end=end,
        timezone=location.timezone,
        names=STATE.roster.names(),  # #1768: a waiter added in Personal by name too
        cutoff=location.business_day_cutoff,  # TM-2030: the day a dish refund falls on
    )
    return f.SalesReport(
        location_id=demo.LOC, start=start, end=end, group_by=group_by, rows=rows, total=total
    )


@router.get(
    "/reports/voids",
    tags=["Reports"],
    summary="The voids of business days, one row each",
    description="Needs `reports.read` (an owner, an admin, a manager, also in a PIN session; "
    "support): anyone else is `403`. Since #1970 (proposed, recommended default "
    '"anulaciones-del-dia"; waiter loop r90): every dish taken off after a station got it '
    "(the corte's voids, `tamal_pos_core.day_voids`) on the location's bills of those business "
    "days, open ones too, oldest first: the corte's row (`VoidItem`: dish, units, gross, reason, "
    "made or not, who took it off, who allowed it, when) and the bill's `table_label`. `count` "
    "and `amount` cover every one; `items` keeps the most recent 200 (`items_omitted` the "
    "rest); `staff_names` names each person a row names. `start` and `end` go together, or "
    "neither: then the days are the location's business day now (the server's clock, as "
    "`GET /v1/reports/sales`). A caller who can see more than one location names one.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
        422: {"model": ErrorResponse, "description": "`validation_error`."},
    },
    **perm(P.reports_read),
)
def get_voids_report(
    auth: UserAuth,
    start: Annotated[
        dt.date | None,
        Query(description="First business date, inclusive. Left out with `end`: today."),
    ] = None,
    end: Annotated[
        dt.date | None,
        Query(description="Last business date, inclusive. Left out with `start`: today."),
    ] = None,
    location_id: OptionalLocation = None,
) -> f.VoidsReport:
    me = me_of(auth.credentials if auth else "")
    if P.reports_read not in me.permissions:
        raise forbidden()
    if (start is None) != (end is None):
        raise ApiError(
            422, ErrorCode.validation_error, "Send start and end together, or neither.",
            "Indica las dos fechas, o ninguna para hoy.",
            details=[ErrorDetail(field="start" if start is None else "end", message="missing")],
        )  # fmt: skip
    if location_id is not None and location_id != demo.LOC:
        raise not_found("location")
    location = STATE.location[1]
    if start is None or end is None:
        start = end = business_date(_now(), location.timezone, location.business_day_cutoff)
    return day_voids.day_voids(
        (order for _, order in STATE.orders.values() if order.location_id == demo.LOC),
        location_id=demo.LOC,
        start=start,
        end=end,
        names=STATE.roster.names(),
    )


@router.get(
    "/alerts",
    tags=["Alerts"],
    summary="List alerts",
    description="A caller without `costing.read` (a PIN session) gets no cost alert: "
    "`price_increase`, `inventory_variance` and `margin_breach` carry prices, a count's money "
    "or a dish's food cost. A caller without `reports.read` gets no `cash_difference`: a "
    "drawer's money. A seen alert is open again when its problem gets worse. Without "
    "`status`, the ones that ended (`resolved`) are left out.",
    **perm(P.alerts_read),
)
def list_alerts(
    sees_costs: SeesCosts,
    sees_shifts: SeesShifts,
    location_id: OptionalLocation = None,
    status: Annotated[f.AlertStatus | None, Query()] = None,
    kind: Annotated[f.AlertKind | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[f.Alert]:
    told = alerts.refresh(STATE.inventory, _dish_costs(), scope_cash())
    rows = [a for a in told if kind is None or a.kind is kind]
    rows = [a for a in rows if sees_costs or a.kind not in costs.COST_ALERTS]
    # #1998: a drawer's difference is shift money, `reports.read`'s (as `pos_shift`)
    rows = [a for a in rows if sees_shifts or a.kind is not f.AlertKind.cash_difference]
    return page([a for a in rows if status is None or a.status is status], limit, cursor)


@router.post(
    "/alerts/{id}/ack",
    tags=["Alerts"],
    summary="Mark an alert as seen",
    description="For everybody who sees it. If it is worse by now than the `level` sent, it is "
    "left `open` and answered as it is. `support` only reads: `403`.",
    dependencies=[Depends(costs.not_support)],
    **perm(P.alerts_read),
)
def acknowledge_alert(id: UUID, body: f.AlertAck) -> f.Alert:
    return alerts.mark(STATE.inventory, id, True, body.level)


@router.delete(
    "/alerts/{id}/ack",
    tags=["Alerts"],
    summary="Mark an alert as not seen",
    description="Undoes `POST .../ack`: the alert is open again if its problem still lasts.",
    dependencies=[Depends(costs.not_support)],
    **perm(P.alerts_read),
)
def reopen_alert(id: UUID) -> f.Alert:
    return alerts.mark(STATE.inventory, id, False)


@router.post(
    "/files",
    tags=["Files"],
    status_code=201,
    summary="Upload a photo or a document",
    description=(
        "Returns an id to attach to an expense or a waste entry. A JPEG, PNG, WebP, HEIC, PDF or"
        " XML of up to 5 MiB, told by its bytes (`415` otherwise, `413` when it is bigger). The"
        " same file twice gives the same id."
    ),
    responses={
        413: {
            "model": ErrorResponse,
            "description": "`payload_too_large`: the file is over 5 MiB.",
        },
        415: {
            "model": ErrorResponse,
            "description": "`validation_error`: the bytes are not a kind kept for this purpose.",
        },
    },
)
def upload_file(
    purpose: Annotated[f.FilePurpose, Form()], file: Annotated[UploadFile, File()]
) -> f.StoredFile:
    return demo.FILE.model_copy(
        update={
            "id": uuid4(),
            "purpose": purpose,
            "mime": file.content_type or "application/octet-stream",
        }
    )


@router.get("/files/{id}", tags=["Files"], summary="Get a short-lived link to a file")
def get_file(id: UUID) -> f.StoredFile:
    return demo.FILE.model_copy(update={"id": id, "url": "https://files.example.invalid/signed"})
