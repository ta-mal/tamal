"""What the mock remembers of the storeroom (TM-184): ingredients, recipes, the ledger, goods in,
waste and counts, so the Inventario screens can be used for real over it. It starts as the demo
restaurant and lives in `state.PosState`, so it resets with it. A caller that sends
`X-Mock-Scope` (a browser test) gets a storeroom of its own.
"""

import datetime as dt
from collections.abc import Sequence
from contextvars import ContextVar
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID, uuid4

from fastapi import Request

from mermia_fixtures import tamal as t
from tamal_contracts import finance as f
from tamal_contracts import inventory as inv
from tamal_contracts import purchasing as pu
from tamal_contracts.catalog import MenuItem
from tamal_contracts.common import ErrorCode, ErrorDetail, Model, PaletteColor
from tamal_contracts.pos import PaymentMethod
from tamal_contracts.variance import over_tolerance, variance
from tamal_mock_api import demo
from tamal_mock_api.kit import ApiError, find, not_found, patched

D = Decimal
type Changes[T] = dict[UUID, tuple[T | None, T]]
SCOPE: ContextVar[str | None] = ContextVar("inventory_scope", default=None)
_BIG = {"kg": ("g", D(1000)), "l": ("ml", D(1000))}


async def in_scope(request: Request) -> None:
    """A router dependency. Async on purpose: a sync one runs in another thread and what it sets
    would not reach the route."""
    SCOPE.set(request.headers.get("x-mock-scope"))


def _refused(message: str, message_es: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, message_es)


def _cents(pesos: Decimal) -> int:
    return int((pesos * 100).quantize(D(1), rounding=ROUND_HALF_UP))


def _six(value: Decimal) -> Decimal:
    return value.quantize(D("0.000001"), rounding=ROUND_HALF_UP)


def business_day(at: dt.datetime) -> dt.date:
    """The business date of an instant, as the real API's `app.menu_business_day`: the demo's zone,
    and the day ends at its cutoff (05:00), not at midnight (#1495)."""
    local, cutoff = at.astimezone(demo.TZ), t.BUSINESS_DAY_CUTOFF
    return (local - dt.timedelta(hours=cutoff.hour, minutes=cutoff.minute)).date()


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _today() -> dt.date:
    return business_day(_now())


# (name, grams expected, grams counted, pesos per gram): the count of a week before the demo's.
_BEFORE = (
    ("Bistec de res", D(5200), D(4400), D("0.21")),
    ("Queso Oaxaca", D(4000), D(3500), D("0.14")),
    ("Tortilla de maíz", D(6050), D(6000), D("0.022")),
)


def _count_before() -> tuple[inv.Count, list[inv.StockMovement]]:
    """An earlier count, so another date can be chosen. What it took out had come in just before,
    so today's stock is still the demo's."""
    last, id = demo.count(), demo.uid("count:before")
    when = last.started_at - dt.timedelta(days=7)
    lines, moves = [], []
    for name, expected, counted, cost in _BEFORE:
        like = next(x for x in last.lines if x.name == name)
        entry = inv.QtyInUnit(qty=counted, unit="g")
        lines.append(
            like.model_copy(update={"counted_qty": counted, "entries": [entry], "counted_at": when})
        )
        for kind, source, source_id, qty in (
            (
                inv.MovementKind.manual_adjustment,
                inv.MovementSource.adjustment,
                demo.uid("before:came-in"),
                expected - counted,
            ),
            (
                inv.MovementKind.count_adjustment,
                inv.MovementSource.stock_count,
                id,
                counted - expected,
            ),
        ):
            moves.append(
                inv.StockMovement(
                    id=demo.uid(f"mov:before:{name}:{kind}"),
                    location_id=demo.LOC,
                    ingredient_id=like.ingredient_id,
                    kind=kind,
                    qty_delta=qty,
                    unit_cost=cost,
                    value=_cents(qty * cost),
                    occurred_at=when,
                    business_date=when.date(),
                    source=source,
                    source_id=source_id,
                    created_by=demo.MARISOL,
                )
            )
    count = last.model_copy(
        update={
            "id": id,
            "started_at": when,
            "closed_at": when,
            "progress": inv.CountProgress(total=len(lines), counted=len(lines)),
            "lines": lines,
        }
    )
    return count, moves


def goods_of(purchase: pu.Purchase) -> dict[UUID, tuple[Decimal, int]]:
    """What a purchase brought: base units and centavos of each ingredient."""
    out: dict[UUID, tuple[Decimal, int]] = {}
    for x in purchase.lines:
        if x.ingredient_id is not None and x.qty_base is not None:
            qty, paid = out.get(x.ingredient_id, (D(0), 0))
            out[x.ingredient_id] = (qty + x.qty_base, paid + x.line_total)
    return out


@dataclass
class Price:
    """The cost a purchase gave an ingredient, or a person (with an id of its own), and what it
    replaced (its IVA box too)."""

    purchase_id: UUID
    before: Decimal | None
    after: Decimal | None
    iva_before: bool


class InventoryState:
    def __init__(self) -> None:
        self.ingredients: dict[UUID, inv.Ingredient] = {i.id: i for i in demo.INGREDIENTS}
        # The dish with no category costs what P002 does, so its recipe is that one's.
        self.recipes: dict[UUID, inv.Recipe] = dict(demo.RECIPE_OF)
        # the version in effect today (0: none) of a target whose stored recipe is not the one
        self.current_versions: dict[UUID, int] = {}
        self.recipes[demo.UNCATEGORIZED_DISH_ID] = demo.RECIPE_OF[demo.item_id("P002")].model_copy(
            update={
                "id": demo.uid("recipe:uncategorized"),
                "target_id": demo.UNCATEGORIZED_DISH_ID,
                "target_name": "Platillo del día",
            }
        )
        before, found = _count_before()
        self.movements: list[inv.StockMovement] = [*found, *demo.MOVEMENTS]
        self.waste: list[inv.WasteEntry] = list(demo.WASTE)
        self.purchases: dict[UUID, pu.Purchase] = {p.id: self._named(p) for p in demo.PURCHASES}
        # Every price a purchase set, in order, by ingredient. The demo's first one set today's.
        first = demo.PURCHASES[0]
        self.prices: dict[UUID, list[Price]] = {}
        for line in first.lines:
            row = self.ingredients[line.ingredient_id or first.id]
            old = next(k for k, id in demo.ING.items() if id == row.id)
            was = demo.unit_cost(old, demo.TODAY - dt.timedelta(days=1))
            self.prices[row.id] = [Price(first.id, was, row.current_cost, False)]
        # What each supplier's words mean, by its RFC and the words (`purchasing`), and the
        # purchases that taught it, the last one wins; None: to be asked.
        self.learned: dict[tuple[str, str], list[tuple[UUID, pu.PurchaseLineDecision | None]]] = {}
        self.issuers: dict[UUID, str] = {}
        self.last_payment_method: PaymentMethod | None = None
        self.expenses: list[f.Expense] = list(demo.EXPENSES)
        self.purchase_expenses: dict[UUID, set[UUID]] = {}
        # What was ordered (`purchasing`), as it was saved; the deliveries by the order's line: the
        # purchase and what it brought. And the invoice that was saved over a delivery.
        self.orders: dict[UUID, pu.PurchaseOrder] = {}
        self.deliveries: dict[UUID, list[tuple[UUID, Decimal]]] = {}
        self.replaced: dict[UUID, UUID] = {}
        # The IVA of each line typed by hand, to split its total.
        self.typed_tax: dict[UUID, int] = {}
        self.order_keys: dict[str, tuple[str, Model]] = {}
        self.suppliers: list[pu.Supplier] = list(demo.SUPPLIERS)
        self.categories: list[f.ExpenseCategory] = list(demo.EXPENSE_CATEGORIES)
        self.areas: list[inv.StorageArea] = list(demo.STORAGE_AREAS)
        self.counts: dict[UUID, inv.Count] = {c.id: c for c in (before, demo.count())}
        # What each import (`ingredient_import`) changed, by id: before and after. And its answer
        # by `Idempotency-Key`: a retry is the same import.
        self.imports: dict[UUID, tuple[Changes[inv.Ingredient], Changes[inv.Recipe]]] = {}
        self.import_keys: dict[str, inv.ImportResult] = {}
        # The alerts (`alerts`), by kind and subject, and how bad each was when it was seen.
        self.alerts: dict[tuple[f.AlertKind, UUID], f.Alert] = {}
        self.seen_level: dict[UUID, Decimal] = {}

    def create_supplier(self, body: pu.SupplierCreate) -> pu.Supplier:
        made = pu.Supplier(id=uuid4(), version=1, **body.model_dump())
        self.suppliers.append(made)
        return made

    def keep_supplier(self, row: pu.Supplier) -> None:
        self.suppliers = [row if s.id == row.id else s for s in self.suppliers]

    def can_sell(self, supplier_id: UUID | None) -> None:
        """As the real API: an ingredient is linked only to an active supplier of the restaurant."""
        if supplier_id is not None and not find(self.suppliers, supplier_id, "supplier").is_active:
            raise _refused("archived", "Este proveedor está archivado: actívalo primero.")

    def _free_name(self, name: str, id: UUID | None = None) -> None:
        if any(c.name == name and c.id != id for c in self.categories):
            raise ApiError(
                409,
                ErrorCode.conflict,
                "Another category has this name.",
                "Ya hay una categoría con ese nombre. Usa otro nombre.",
            )

    def create_category(self, body: f.ExpenseCategoryCreate) -> f.ExpenseCategory:
        self._free_name(body.name)
        used = [c.color for c in self.categories]
        color = body.color or min(PaletteColor, key=used.count)
        made = f.ExpenseCategory(id=uuid4(), version=1, name=body.name, kind=body.kind, color=color)
        self.categories.append(made)
        return made

    def edit_category(
        self, old: f.ExpenseCategory, body: f.ExpenseCategoryUpdate
    ) -> f.ExpenseCategory:
        if body.version not in (None, old.version):
            raise ApiError(
                409,
                ErrorCode.version_conflict,
                f"The expense category is at version {old.version}.",
                "Esta categoría cambió desde que la viste. Revísala otra vez.",
            )
        row = patched(old, body)
        self._free_name(row.name, row.id)
        self.categories = [row if c.id == row.id else c for c in self.categories]
        return row

    def create_area(self, body: inv.StorageAreaCreate) -> inv.StorageArea:
        if any(a.location_id == body.location_id and a.name == body.name for a in self.areas):
            raise ApiError(
                409,
                ErrorCode.conflict,
                "Another storage area of this location has this name.",
                "Ya hay un área con ese nombre en esta sucursal. Usa otro nombre.",
            )
        made = inv.StorageArea(id=uuid4(), version=1, **body.model_dump())
        self.areas.append(made)
        return made

    def adjust(self, body: inv.AdjustmentCreate) -> inv.AdjustmentResult:
        """As the real API: an opening balance only for what has not moved here."""
        id, before = uuid4(), len(self.movements)
        opening = body.kind is inv.AdjustmentKind.opening_balance
        moves = []
        for line in body.lines:
            row = self.ingredient(line.ingredient_id)
            if opening and any(m.ingredient_id == row.id for m in self.movements):
                raise ApiError(
                    409,
                    ErrorCode.conflict,
                    "The adjustment is in use.",
                    "Este ingrediente ya tiene movimientos en esta sucursal: usa un ajuste.",
                )
            moves.append((row.id, self.base(row, line.qty, line.unit)))
        for ingredient_id, qty in moves:
            if qty:
                kind = inv.MovementKind(body.kind.value)
                self._move(kind, inv.MovementSource.adjustment, id, ingredient_id, qty)
        return inv.AdjustmentResult(movements=self.movements[before:])

    # Ingredients ------------------------------------------------------------------------------

    def ingredient(self, id: UUID) -> inv.Ingredient:
        return find(self.listed(), id, "ingredient")

    def listed(self) -> list[inv.Ingredient]:
        """Every ingredient with today's cost: a prepared one costs what its recipe does."""
        return [i.model_copy(update={"current_cost": self.cost(i.id)}) for i in self.raw()]

    def raw(self) -> list[inv.Ingredient]:
        return list(self.ingredients.values())

    def create(self, body: inv.IngredientCreate) -> inv.Ingredient:
        self.can_sell(body.default_supplier_id)
        made = inv.Ingredient(
            id=uuid4(),
            version=1,
            current_cost=body.unit_cost,
            **{**body.model_dump(exclude={"unit_cost"}), "yield_pct": body.yield_pct or "100"},
        )
        self.ingredients[made.id] = made
        return made

    def update(self, old: inv.Ingredient, body: inv.IngredientUpdate) -> inv.Ingredient:
        self.can_sell(body.default_supplier_id)
        row = patched(old, body)
        if body.unit_cost is not None:
            if body.unit_cost != old.current_cost:
                typed = Price(uuid4(), old.current_cost, body.unit_cost, old.buys_with_iva)
                self.prices.setdefault(old.id, []).append(typed)
            row = row.model_copy(update={"current_cost": body.unit_cost})
        self.ingredients[row.id] = row
        return row

    def archive(self, row: inv.Ingredient) -> None:
        self.ingredients[row.id] = self.ingredients[row.id].model_copy(update={"is_active": False})

    def base(self, ingredient: inv.Ingredient, qty: Decimal, unit: str) -> Decimal:
        """A typed quantity in the ingredient's base unit."""
        if unit == ingredient.base_unit:
            return qty
        base, factor = _BIG.get(unit, (None, D(0)))
        if base == ingredient.base_unit:
            return qty * factor
        for bought in ingredient.purchase_units:
            if bought.name == unit:
                return qty * bought.qty_base
        raise _refused(f"unknown unit {unit}", "Esa unidad no corresponde al insumo.")

    # Costs ------------------------------------------------------------------------------------

    def cost(self, id: UUID) -> Decimal | None:
        """Pesos per base unit; None when a price is missing."""
        cost = self._each(id)
        return None if cost is None else _six(cost)

    def _each(self, id: UUID) -> Decimal | None:
        """The same, unrounded: a recipe is rounded once, at the end."""
        row = self.ingredients[id]
        recipe = self.recipes.get(id)
        if not row.is_prepared or recipe is None:
            return row.current_cost
        batch = self.batch(recipe)
        return None if batch is None else batch / recipe.yield_qty

    def _line(self, line: inv.RecipeLine) -> Decimal | None:
        cost = self._each(line.ingredient_id)
        if cost is not None and self.ingredients[line.ingredient_id].is_prepared:
            return line.qty_base * cost  # its loss is in what its recipe makes
        pct = line.yield_override_pct or self.ingredients[line.ingredient_id].yield_pct
        return None if cost is None else line.qty_base * 100 / pct * cost

    def batch(self, recipe: inv.Recipe) -> Decimal | None:
        """Pesos of the whole recipe, unrounded."""
        costs = [self._line(x) for x in recipe.lines]
        known = [x for x in costs if x is not None]
        return sum(known, D(0)) if len(known) == len(costs) else None

    def shown(self, recipe: inv.Recipe) -> inv.Recipe:
        """The recipe at today's prices."""
        batch = self.batch(recipe)
        lines = []
        for line in recipe.lines:
            cost = self._line(line)
            lines.append(line.model_copy(update={"cost": None if cost is None else _cents(cost)}))
        per = None if batch is None else _six(batch / recipe.yield_qty)
        return recipe.model_copy(update={"lines": lines, "cost_per_yield_unit": per})

    def dish_cost(self, item_id: UUID, row: f.DishCost, item: MenuItem | None) -> f.DishCost:
        """`row`, the demo's, at what the recipe and the prices are now."""
        recipe = self.recipes.get(item_id)
        batch = None if recipe is None else self.batch(recipe)
        cost = None if recipe is None or batch is None else _cents(batch / recipe.yield_qty)
        if cost == row.cost:
            return row
        like = item or demo.ITEM[demo.item_id("P002")]
        now = demo.dish_at_cost(like, cost, (row.target_food_cost_pct, row.target_source))
        return now.model_copy(
            update={"menu_item_id": item_id, "name": row.name, "category_id": row.category_id}
        )

    def dish_detail(self, detail: f.DishCostDetail, item: MenuItem | None) -> f.DishCostDetail:
        id = detail.menu_item_id
        now = self.dish_cost(id, detail, item)
        recipe = self.recipes.get(id)
        if now is detail and (recipe is None or recipe.id == detail.recipe_id):
            return detail
        # the dearest first, those with no price before
        lines = sorted(
            [] if recipe is None else recipe.lines,
            key=lambda x: (
                (cost := self._line(x)) is not None,
                -(cost or D(0)),
                self.ingredients[x.ingredient_id].name,
            ),
        )
        batch = None if recipe is None else self.batch(recipe)
        per = D(1) if recipe is None else recipe.yield_qty
        costs = [self._line(x) for x in lines]
        components = [
            f.CostComponent(
                ingredient_id=x.ingredient_id,
                name=self.ingredients[x.ingredient_id].name,
                qty_base=x.qty_base,
                base_unit=self.ingredients[x.ingredient_id].base_unit,
                unit_cost=self.cost(x.ingredient_id),
                cost=None if cost is None else _cents(cost / per),  # of one portion
                share_pct=(cost / batch * 100).quantize(D("0.0001"), ROUND_HALF_UP)
                if cost is not None and batch
                else None,
                is_prepared=self.ingredients[x.ingredient_id].is_prepared,
            )
            for x, cost in zip(lines, costs, strict=True)
        ]
        fields = {name: getattr(now, name) for name in f.DishCost.model_fields}
        return f.DishCostDetail(
            **fields,
            recipe_id=recipe.id if recipe else None,
            as_of=detail.as_of,
            components=components,
        )

    # Recipes ----------------------------------------------------------------------------------

    def _contains(self, id: UUID, target: UUID) -> bool:
        recipe = self.recipes.get(id)
        return id == target or (
            recipe is not None
            and any(self._contains(x.ingredient_id, target) for x in recipe.lines)
        )

    def save_recipe(self, body: inv.RecipeUpsert, name: str) -> inv.Recipe:
        lines = []
        for x in body.lines:
            used = self.ingredient(x.ingredient_id)
            if self._contains(x.ingredient_id, body.target_id):
                raise _refused(
                    "the recipe contains itself", "Una receta no puede llevarse a sí misma."
                )
            lines.append(
                inv.RecipeLine(
                    id=uuid4(),
                    ingredient_id=x.ingredient_id,
                    qty=x.qty,
                    unit=x.unit,
                    qty_base=self.base(used, x.qty, x.unit),
                    yield_override_pct=x.yield_override_pct,
                )
            )
        was = self.recipes.get(body.target_id)
        since = body.effective_from or _today()

        def key(of: Sequence[inv.RecipeLine]) -> list[tuple[str, Decimal, Decimal]]:
            return sorted(
                (str(x.ingredient_id), x.qty_base, x.yield_override_pct or Decimal(0)) for x in of
            )

        # as `app.upsert_recipe`: the same recipe again writes nothing, then the version seen
        if (
            was is not None
            and (was.status, was.yield_qty) == (body.status, body.yield_qty)
            and (was.effective_from or since) <= since
            and key(was.lines) == key(lines)
        ):
            return self.shown(was)
        if was is not None and was.status == "confirmed" and (was.effective_from or since) > since:
            raise _refused(
                "a later version of this recipe already starts after that date",
                "Ya hay una versión de esta receta que empieza después de esa fecha.",
            )
        # as `app.recipe_of_record`: a draft or a later day leaves the one in effect where it was
        today = _today()
        now = 0
        if was is not None:
            starts = was.effective_from or today
            if was.status == "confirmed" and starts <= today:
                now = was.recipe_version
            else:
                unless = 0 if starts > today else was.recipe_version
                now = self.current_versions.get(body.target_id, unless)
        if body.recipe_version not in (None, now):
            raise ApiError(
                409,
                ErrorCode.version_conflict,
                "The recipe changed since it was read.",
                "Esta receta cambió desde que la viste. No se guardó.",
            )
        recipe = inv.Recipe(
            id=uuid4(),
            target_kind=body.target_kind,
            target_id=body.target_id,
            target_name=name,
            recipe_version=1 if was is None else was.recipe_version + 1,
            effective_from=since,
            yield_qty=body.yield_qty,
            status=body.status,
            version=1,
            lines=lines,
        )
        self.recipes[body.target_id] = recipe
        if since > today or (body.status == "draft" and now and was and was.status == "confirmed"):
            self.current_versions[body.target_id] = now
        elif body.status != "draft" or body.target_id not in self.current_versions:
            self.current_versions.pop(body.target_id, None)
        if body.target_kind is inv.RecipeTargetKind.ingredient:
            row = self.ingredients[body.target_id]
            self.ingredients[row.id] = row.model_copy(update={"is_prepared": True})
        return self.shown(recipe)

    def _needs(self, id: UUID, qty: Decimal) -> dict[UUID, Decimal]:
        """What `qty` of a dish or a preparation takes out: its preparations open into their
        own ingredients."""
        recipe = self.recipes.get(id)
        if recipe is None:
            return {id: qty}
        out: dict[UUID, Decimal] = {}
        for x in recipe.lines:
            pct = x.yield_override_pct or self.ingredients[x.ingredient_id].yield_pct
            each = x.qty_base * 100 / pct * qty / recipe.yield_qty
            for key, value in self._needs(x.ingredient_id, each).items():
                out[key] = out.get(key, D(0)) + value
        return out

    # The ledger -------------------------------------------------------------------------------

    def _move(
        self,
        kind: inv.MovementKind,
        source: inv.MovementSource,
        source_id: UUID,
        id: UUID,
        qty: Decimal,
    ) -> None:
        cost = self.cost(id)
        self.movements.append(
            inv.StockMovement(
                id=uuid4(),
                location_id=demo.LOC,
                ingredient_id=id,
                kind=kind,
                qty_delta=_six(qty).normalize() + 0,
                unit_cost=cost,
                value=None if cost is None else _cents(qty * cost),
                occurred_at=_now(),
                business_date=_today(),
                source=source,
                source_id=source_id,
                created_by=demo.MARISOL,
            )
        )

    def _forget(self, source_id: UUID) -> None:
        self.movements = [m for m in self.movements if m.source_id != source_id]

    def on_hand(self, id: UUID) -> Decimal:
        return sum((m.qty_delta for m in self.movements if m.ingredient_id == id), D(0))

    def stock(self) -> list[inv.StockItem]:
        """The demo's rows as they are now, and one for each other ingredient that moved."""
        seen = {s.ingredient_id: s for s in demo.STOCK}
        moved = {m.ingredient_id for m in self.movements}
        rows = []
        for i in self.raw():
            if i.id not in seen and i.id not in moved:
                continue
            level = next((x for x in i.levels if x.location_id == demo.LOC), None)
            low = level.min_qty if level else None
            now, cost = self.on_hand(i.id), self.cost(i.id)
            status = (
                inv.StockStatus.negative
                if now < 0
                else inv.StockStatus.no_level
                if low is None
                else inv.StockStatus.below_min
                if now < low
                else inv.StockStatus.ok
            )
            counted = [
                c.closed_at
                for c in self.counts.values()
                if any(x.ingredient_id == i.id for x in c.lines)
            ]
            was = seen.get(i.id)
            rows.append(
                inv.StockItem(
                    ingredient_id=i.id,
                    name=i.name,
                    base_unit=i.base_unit,
                    storage_area_id=level.storage_area_id if level else None,
                    on_hand=now,
                    unit_cost=cost,
                    value=None if cost is None else _cents(now * cost),
                    min_qty=low,
                    max_qty=level.max_qty if level else None,
                    status=status,
                    last_counted_at=counted[-1]
                    if counted
                    else (was.last_counted_at if was else None),
                )
            )
        order = {s.ingredient_id: n for n, s in enumerate(demo.STOCK)}
        return sorted(rows, key=lambda s: order.get(s.ingredient_id, len(order)))

    # Goods in ---------------------------------------------------------------------------------

    def receive(self, body: inv.ReceiptCreate) -> pu.Purchase:
        if body.id is not None and body.id in self.purchases:
            return self.purchases[body.id]
        return self.enter_typed([body], body.id or uuid4())

    def bought(self, id: UUID, qty: Decimal, unit: str) -> tuple[inv.Ingredient, Decimal]:
        """An ingredient that can be bought now, and the quantity in its base unit."""
        row = self.ingredient(id)
        if row.is_prepared:
            raise _refused("a preparation is not bought", "Una preparación no se compra.")
        if not row.is_active:
            raise _refused("archived", f"«{row.name}» está archivado: actívalo primero.")
        base = self.base(row, qty, unit)
        if base <= 0:
            raise _refused("qty must be above 0", "Escribe una cantidad mayor que 0.")
        return row, base

    def enter_typed(
        self, goods: list[inv.ReceiptCreate], id: UUID, order: pu.PurchaseOrder | None = None
    ) -> pu.Purchase:
        """What came in, typed by hand, as one purchase."""
        came = []
        for x in goods:
            net = D(x.paid) / 100 / (D("1.16") if x.includes_iva else 1)
            came.append((x, *self.bought(x.ingredient_id, x.qty, x.unit), net))
        now = _now()
        subtotal, paid = sum(_cents(net) for *_, net in came), sum(x.paid for x in goods)
        made = pu.Purchase(
            id=id,
            location_id=goods[0].location_id,
            supplier_id=order.supplier_id if order else None,
            supplier_name=order.supplier_name if order else None,
            purchase_order_id=order.id if order else None,
            status=pu.PurchaseStatus.confirmed,
            capture=pu.CaptureMethod.manual,
            document_date=_today(),
            received_at=now,
            lines=[
                pu.PurchaseLine(
                    id=uuid4(),
                    description=row.name,
                    ingredient_id=row.id,
                    match=pu.LineMatch.matched,
                    qty=x.qty,
                    unit=x.unit,
                    unit_price=_six(net / x.qty),
                    line_total=_cents(net),
                    qty_base=qty,
                    ingredient_name=row.name,
                    base_unit=row.base_unit,
                )
                for x, row, qty, net in came
            ],
            subtotal=subtotal,
            tax=paid - subtotal,
            total=paid,
            created_by=demo.MARISOL,
            confirmed_by=demo.MARISOL,
            confirmed_at=now,
            version=1,
        )
        self.purchases[id] = made
        for line, x in zip(made.lines, goods, strict=True):
            self.typed_tax[line.id] = x.paid - line.line_total
        for x, row, qty, net in came:
            price = _six(net / qty) if x.paid else row.current_cost
            self._set_price(id, row.id, price, x.includes_iva)
            self._move(inv.MovementKind.purchase, inv.MovementSource.purchase, id, row.id, qty)
        return made

    def split(self, one: pu.Purchase, brings: set[UUID]) -> None:
        """What an invoice does not bring of a delivery moves as it is to a purchase of its own."""
        rest = [x for x in one.lines if x.ingredient_id not in brings]
        if not rest:
            return
        id = uuid4()
        for of, lines in ((id, rest), (one.id, [x for x in one.lines if x not in rest])):
            net, tax = (
                sum(x.line_total for x in lines),
                sum(self.typed_tax.get(x.id, 0) for x in lines),
            )
            sums = {"lines": lines, "subtotal": net, "tax": tax, "total": net + tax}
            self.purchases[of] = one.model_copy(update={"id": of, **sums})
        moved = {x.ingredient_id for x in rest}
        self.movements = [
            x.model_copy(update={"source_id": id})
            if x.source_id == one.id and x.ingredient_id in moved
            else x
            for x in self.movements
        ]
        for price in (p for i in moved if i for p in self.prices.get(i, [])):
            if price.purchase_id == one.id:
                price.purchase_id = id
        mine = {x.id for o in self.orders.values() for x in o.lines if x.ingredient_id in moved}
        for line_id in mine & self.deliveries.keys():
            self.deliveries[line_id] = [
                (id if by == one.id else by, qty) for by, qty in self.deliveries[line_id]
            ]

    def _named(self, purchase: pu.Purchase) -> pu.Purchase:
        """The demo's purchase with what its lines say since v0.86.0."""
        lines = []
        for x in purchase.lines:
            row = self.ingredients.get(x.ingredient_id) if x.ingredient_id else None
            if row is not None and x.qty_base is not None:
                each = _six(x.qty_base / x.qty)
                more = {
                    "ingredient_name": row.name, "base_unit": row.base_unit, "qty_per_unit": each,
                }  # fmt: skip
                x = x.model_copy(update=more)
            lines.append(x)
        return purchase.model_copy(update={"lines": lines})

    def _set_price(
        self, purchase_id: UUID, id: UUID, cost: Decimal | None, iva: bool | None = None
    ) -> None:
        """`iva` None: an invoice says its IVA, so the box of the typed form stays."""
        row = self.ingredients[id]
        price = Price(purchase_id, row.current_cost, cost, row.buys_with_iva)
        self.prices.setdefault(id, []).append(price)
        update = {"current_cost": cost, "buys_with_iva": row.buys_with_iva if iva is None else iva}
        self.ingredients[id] = row.model_copy(update=update)

    def enter(self, purchase: pu.Purchase) -> None:
        """A confirmed invoice: its ingredients come in, each at what all its lines paid for it."""
        for id, (qty, paid) in goods_of(purchase).items():
            cost = _six(D(paid) / 100 / qty) if paid else self.ingredients[id].current_cost
            self._set_price(purchase.id, id, cost)
            kind, source = inv.MovementKind.purchase, inv.MovementSource.purchase
            self._move(kind, source, purchase.id, id, qty)

    def price_points(self, id: UUID) -> list[f.IngredientPricePoint]:
        """What the purchases saved since the demo's own paid for it, the oldest first."""
        points = []
        for price in self.prices.get(id, []):
            made = self.purchases.get(price.purchase_id)
            own = any(x.id == price.purchase_id for x in demo.PURCHASES)
            paid = made and any(x.ingredient_id == id and x.line_total for x in made.lines)
            if made is None or own or not paid or price.after is None:
                continue
            points.append(
                f.IngredientPricePoint(
                    effective_from=made.document_date,
                    unit_price=price.after,
                    source=f.PriceSource(made.capture.value),
                    supplier_id=made.supplier_id,
                    supplier_name=made.supplier_name,
                    purchase_id=made.id,
                    change_pct=round((price.after / price.before - 1) * 100, 4)
                    if price.before and price.after < price.before * 10
                    else None,
                )
            )
        return points

    def _price_after_cancel(self, purchase_id: UUID, id: UUID) -> Price | None:
        """The price to take back: the last one set, and nobody typed another since."""
        last = self.prices[id][-1] if self.prices.get(id) else None
        now = self.ingredients[id].current_cost
        return last if last and last.purchase_id == purchase_id and last.after == now else None

    def _counted_since(self, purchase: pu.Purchase, id: UUID) -> bool:
        """What was counted after a purchase stays when it is cancelled."""
        since = purchase.confirmed_at
        return since is not None and any(
            c.closed_at is not None and c.closed_at > since and x.ingredient_id == id
            for c in self.counts.values()
            for x in c.lines
        )

    def expenses_of(self, id: UUID) -> list[f.Expense]:
        mine = self.purchase_expenses.get(id, set())
        return [e for e in self.expenses if e.id in mine]

    def check_category(self, id: UUID) -> None:
        """The real API's `app.expense_check`: a category it has, and an active one."""
        if not any(c.id == id and c.is_active for c in self.categories):
            raise ApiError(
                422,
                ErrorCode.validation_error,
                "The catalog refuses this expense.",
                "Revisa los datos e intenta de nuevo.",
                details=[ErrorDetail(field="category_id", message="refused")],
            )

    def create_expense(self, body: f.ExpenseCreate) -> f.Expense:
        self.check_category(body.category_id)
        day = body.business_date or demo.TODAY
        return f.Expense(
            id=uuid4(),
            version=1,
            created_by=demo.MARISOL,
            created_at=_now(),
            **{**body.model_dump(), "business_date": day},
        )

    def patch_expense(self, old: f.Expense, body: f.ExpenseUpdate) -> f.Expense:
        if body.category_id not in (None, old.category_id):
            self.check_category(body.category_id)
        return patched(old, body)

    def edit_expense(self, row: f.Expense) -> None:
        self.expenses = [row if e.id == row.id else e for e in self.expenses]

    def cancel_preview(self, purchase: pu.Purchase, spends: bool) -> pu.CancelPreview:
        costs, below = [], []
        for id, (qty, _) in goods_of(purchase).items():
            row, price = self.ingredients[id], self._price_after_cancel(purchase.id, id)
            if price is not None and price.before != price.after:
                costs.append(
                    pu.CostAfterCancel(
                        ingredient_id=id,
                        name=row.name,
                        base_unit=row.base_unit,
                        unit_cost=price.before,
                    )
                )
            if self.on_hand(id) < qty and not self._counted_since(purchase, id):
                below.append(row.name)
        names = {c.id: c.name for c in self.categories}
        gone = [
            pu.CancelledExpense(category_name=names[e.category_id], amount=e.amount)
            for e in self.expenses_of(purchase.id)
        ]
        goods = goods_of(purchase)
        stays = sorted(self.ingredients[i].name for i in goods if self._counted_since(purchase, i))
        return pu.CancelPreview(
            costs=costs, below_zero=below, stock_stays=stays, expenses=gone if spends else None
        )

    def reverse(self, id: UUID) -> pu.Purchase:
        """Takes a purchase back out: its stock, its costs and its expenses."""
        made = find(list(self.purchases.values()), id, "purchase")
        if made.status is not pu.PurchaseStatus.confirmed:
            already = made.status is pu.PurchaseStatus.reversed
            raise ApiError(
                409, ErrorCode.conflict, "not a confirmed purchase",
                "Esa compra ya se canceló." if already else "Esa compra todavía no se guarda.",
            )  # fmt: skip
        gone = {"status": pu.PurchaseStatus.reversed}
        self.purchases[id] = made.model_copy(update=gone)
        for key, (qty, _) in goods_of(made).items():
            kind, source = inv.MovementKind.purchase_reversal, inv.MovementSource.purchase
            if not self._counted_since(made, key):
                self._move(kind, source, id, key, -qty)
            price = self._price_after_cancel(id, key)
            if price is not None:
                back = {"current_cost": price.before, "buys_with_iva": price.iva_before}
                self.ingredients[key] = self.ingredients[key].model_copy(update=back)
            self._forget_price(id, key)
        self.learned = {k: [x for x in v if x[0] != id] for k, v in self.learned.items()}
        mine = self.purchase_expenses.pop(id, set())
        self.expenses = [e for e in self.expenses if e.id not in mine]
        return made.model_copy(update={**gone, "id": uuid4(), "reverses_purchase_id": id})

    def _forget_price(self, purchase_id: UUID, id: UUID) -> None:
        """A later purchase no longer goes back to the price of one that was cancelled."""
        held = self.prices.get(id, [])
        for n, price in enumerate(held):
            if price.purchase_id == purchase_id:
                if n + 1 < len(held):
                    held[n + 1].before = price.before
                del held[n]
                return

    # Waste ------------------------------------------------------------------------------------

    def throw_away(self, body: inv.WasteCreate, dish_name: str | None) -> inv.WasteEntry:
        """`dish_name`: of a dish, from the menu; None for an ingredient or a preparation."""
        old = next((w for w in self.waste if w.id == body.id), None)
        if old is not None:
            return old
        if dish_name is not None:
            if body.subject_id not in self.recipes:
                raise _refused("the dish has no recipe", "Este platillo no tiene receta.")
            name, qty = dish_name, body.qty
        else:
            row = self.ingredient(body.subject_id)
            name, qty = row.name, self.base(row, body.qty, body.unit)
        if qty <= 0:
            raise _refused("qty must be above 0", "Escribe una cantidad mayor que 0.")
        id, value = body.id or uuid4(), D(0)
        for key, each in self._needs(body.subject_id, qty).items():
            self._move(inv.MovementKind.waste, inv.MovementSource.waste, id, key, -each)
            value += each * (self.cost(key) or 0)
        entry = inv.WasteEntry(
            id=id,
            location_id=body.location_id,
            subject_kind=body.subject_kind,
            subject_id=body.subject_id,
            subject_name=name,
            qty=body.qty,
            unit=body.unit,
            reason_code=body.reason_code,
            note=body.note,
            photo_file_id=body.photo_file_id,
            value=_cents(value),
            occurred_at=body.occurred_at or _now(),
            business_date=business_day(body.occurred_at or _now()),
            created_by=demo.MARISOL,
            source=inv.WasteSource.erp,
        )
        self.waste.append(entry)
        return entry

    def undo_waste(self, id: UUID) -> None:
        entry = find(self.waste, id, "waste entry")
        if entry.source is inv.WasteSource.void:
            raise ApiError(
                409, ErrorCode.conflict, "the waste follows its order",
                "Esta merma viene de una cancelación.",
            )  # fmt: skip
        self.waste = [w for w in self.waste if w.id != id]
        self._forget(id)

    # Counts -----------------------------------------------------------------------------------

    def count_now(self, body: inv.QuickCountCreate) -> inv.Count:
        if body.id is not None and body.id in self.counts:
            return self.counts[body.id]
        id, now = body.id or uuid4(), _now()
        typed = [(self.ingredient(x.ingredient_id), x.entries) for x in body.lines]
        lines = []
        for row, entries in typed:
            if row.is_prepared or not entries:
                raise _refused("only bought ingredients, with entries", "Revisa las cantidades.")
            qty = sum((self.base(row, e.qty, e.unit) for e in entries), D(0))
            lines.append(
                inv.CountLine(
                    ingredient_id=row.id,
                    name=row.name,
                    base_unit=row.base_unit,
                    storage_area_id=next(
                        (x.storage_area_id for x in row.levels if x.location_id == demo.LOC), None
                    ),
                    counted_qty=qty,
                    entries=entries,
                    counted_by=demo.MARISOL,
                    counted_at=now,
                )
            )
        for line in lines:
            change = (line.counted_qty or D(0)) - self.on_hand(line.ingredient_id)
            if change:
                kind, source = inv.MovementKind.count_adjustment, inv.MovementSource.stock_count
                self._move(kind, source, id, line.ingredient_id, change)
        self.counts[id] = inv.Count(
            id=id,
            location_id=body.location_id,
            storage_area_ids=[],
            status=inv.CountStatus.closed,
            started_at=now,
            started_by=demo.MARISOL,
            closed_at=now,
            closed_by=demo.MARISOL,
            progress=inv.CountProgress(total=len(lines), counted=len(lines)),
            lines=lines,
            version=1,
        )
        return self.counts[id]

    def undo_count(self, id: UUID) -> None:
        if id not in self.counts:
            raise not_found("count")
        del self.counts[id]
        self._forget(id)

    def variance(self, id: UUID) -> inv.Variance:
        """As the real API: the difference is what the count's movements add up to."""
        count = find(list(self.counts.values()), id, "count")
        assert count.closed_at is not None  # the mock keeps no open count
        lines = []
        for x in count.lines:
            own = [m for m in self.movements if m.ingredient_id == x.ingredient_id]
            found = [
                m for m in own if m.source_id == id and m.kind is inv.MovementKind.count_adjustment
            ]
            counted = x.counted_qty or D(0)
            diff = sum((m.qty_delta for m in found), D(0))
            cost = found[0].unit_cost if found else self.cost(x.ingredient_id)
            levels = self.ingredients[x.ingredient_id].levels
            own_pct = next((v.tolerance_pct for v in levels if v.location_id == demo.LOC), None)
            pct = demo.SETTINGS.variance_tolerance_pct if own_pct is None else own_pct
            since = max(
                (
                    c.closed_at
                    for c in self.counts.values()
                    if c.closed_at is not None
                    and c.closed_at < count.closed_at
                    and c.location_id == count.location_id
                    and any(y.ingredient_id == x.ingredient_id for y in c.lines)
                ),
                default=dt.datetime.min.replace(tzinfo=dt.UTC),
            )
            wasted = sum(
                (
                    -m.qty_delta
                    for m in own
                    if m.kind is inv.MovementKind.waste and since < m.occurred_at <= count.closed_at
                ),
                D(0),
            )
            lines.append(
                inv.VarianceLine(
                    ingredient_id=x.ingredient_id,
                    name=x.name,
                    base_unit=x.base_unit,
                    storage_area_id=x.storage_area_id,
                    expected_qty=counted - diff,
                    counted_qty=counted,
                    difference_qty=diff,
                    unit_cost=cost,
                    difference_value=None if cost is None else sum(m.value or 0 for m in found),
                    tolerance_pct=pct,
                    over_tolerance=over_tolerance(counted - diff, diff, pct),
                    waste_qty=wasted,
                )
            )
        areas = [(a.id, a.name) for a in self.areas]
        return variance(id, count.location_id, count.closed_at, lines, areas)
