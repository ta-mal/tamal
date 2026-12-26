"""The Tamal side of 'Taquería El Güero': one ordinary Tuesday at Centro (TM-124).

The same restaurant as `restaurant.py` (its menu, ingredients, suppliers, recipes and prices),
plus what a POS and an ERP need on top: the floor, prep stations, staff with PINs, devices,
modifier groups, stock, a count, waste, production, purchases, a cash shift with its orders,
and expenses. The mock API builds every answer from this module and the seed loads the same
rows, so a screen shows the same restaurant against either.

Ids: what the SR-era seed already had (tenant, locations, menu items, ingredients, suppliers,
recipes, its staff) keeps the seed's id (`build.uid`), because older tests pin those. What is
new with Tamal keeps the id the mock gave it first (`pos_id`), because client tests pin those.

Quantities are in the ingredient's base unit (g, ml, pza); money in centavos; unit costs in
pesos per base unit. The awkward cases the screens must handle are planted on purpose:
- a dish whose modifier is required: every order of tacos asks for the tortilla (`tortilla`),
  every agua for its size (`tamano`);
- a sub-recipe: the salsa verde, made in batches in the kitchen (`PRODUCTION`);
- an ingredient below its minimum (aguacate) and one below zero (piña), in `STOCK`;
- a split that does not divide evenly: the closed order is $1,000.00 in three equal checks,
  333.34 + 333.33 + 333.33 (`CLOSED_ORDER`).
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass, field
from decimal import Decimal

from mermia_fixtures import restaurant as r
from mermia_fixtures.build import uid as seed_uid

# --- ids -----------------------------------------------------------------------------------

POS_NAMESPACE = uuid.UUID("7a3a1e00-0000-4000-8000-000000000000")


def pos_id(key: str) -> str:
    """Id of something that is new with Tamal, the same one the mock has always served."""
    return str(uuid.uuid5(POS_NAMESPACE, key))


LOCATION = "L1"  # Centro: the location the POS story happens in


def tenant_id() -> str:
    return seed_uid("tenant")


def location_id(key: str = LOCATION) -> str:
    return seed_uid("location", key)


def menu_category_id(name: str) -> str:
    return seed_uid("menu_category", name)


def menu_item_id(code: str) -> str:
    return seed_uid("menu_item", code)


def ingredient_id(key: str) -> str:
    return seed_uid("ingredient", key)


def supplier_id(key: str) -> str:
    return seed_uid("supplier", key)


def recipe_id(target: str) -> str:
    """A menu item's recipe by its code, or a prepared ingredient's by its key."""
    return seed_uid("recipe", target)


def recipe_line_id(target: str, ingredient: str) -> str:
    return seed_uid("recipe_line", target, ingredient)


def app_user_id(key: str) -> str:
    return seed_uid("app_user", key)


def staff_id(key: str) -> str:
    person = STAFF_BY_KEY[key]
    if person.seed_name is not None:
        return seed_uid("staff", LOCATION, person.seed_name)
    return pos_id(f"staff:{key}")


# --- the day ---------------------------------------------------------------------------------

DAY = dt.date(2026, 12, 1)  # a Tuesday
UTC_OFFSET = dt.timedelta(hours=-6)
TZ = dt.timezone(UTC_OFFSET)


def at(hour: int, minute: int = 0, day: dt.date = DAY) -> dt.datetime:
    return dt.datetime(day.year, day.month, day.day, hour, minute, tzinfo=TZ)


TAX_RATE = r.TAX_RATE
BUSINESS_DAY_CUTOFF = dt.time(5, 0)
CLOSED_WEEKDAYS: tuple[int, ...] = ()  # open every day: the seed has sales on every weekday
TARGET_FOOD_COST_PCT = Decimal("32")
CARD_FEE_PCT = Decimal("3.5")
VARIANCE_TOLERANCE_PCT = Decimal("3")
TIP_PRESETS_PCT = (Decimal("10"), Decimal("15"), Decimal("20"))


@dataclass(frozen=True)
class Receipt:
    trade_name: str
    legal_name: str
    rfc: str
    tax_regime: str
    place_of_issue: str
    address: str
    footer: str


_CENTRO = next(lo for lo in r.LOCATIONS if lo.key == LOCATION)
RECEIPT = Receipt(
    trade_name=r.TENANT_NAME,
    legal_name="Taquería El Güero S.A. de C.V.",
    rfc="TEG190415MX2",
    tax_regime="601",
    place_of_issue="06000",
    address=_CENTRO.address,
    footer="¡Gracias por su visita!",
)

# Reason lists, code and label as the POS shows it.
VOID_REASONS = (
    ("customer_changed_mind", "El cliente cambió de opinión"),
    ("wrong_item", "Se capturó mal"),
    ("out_of_stock", "Se acabó"),
    ("quality", "Problema de calidad"),
)
DISCOUNT_REASONS = (
    ("house", "Cortesía de la casa"),
    ("complaint", "Queja del cliente"),
    ("staff_meal", "Comida de personal"),
    ("promo", "Promoción"),
)
CASH_MOVEMENT_REASONS = (
    ("supplier_payment", "Pago a proveedor"),
    ("supplies", "Compra de insumos"),
    ("tips_payout", "Reparto de propinas"),
    ("bank_deposit", "Depósito al banco"),
    ("change_fund", "Cambio"),
    ("typo", "Error de captura"),
)
WASTE_REASONS = (
    ("expired", "Caducó"),
    ("dropped", "Se cayó"),
    ("prep_error", "Error de preparación"),
    ("returned", "Lo devolvió el cliente"),
)

# --- people and devices ----------------------------------------------------------------------

OWNER = "owner"  # app_user key: Rodrigo, the owner (restaurant.py's seed)
MANAGER_USER = LOCATION  # app_user key: Lupita, manager at Centro


@dataclass(frozen=True)
class Person:
    key: str
    name: str
    role: str  # tamal_contracts.permissions.Role value
    pin: str  # demo PIN, mock and local seed only
    seed_name: str | None = None  # the SR-era staff row this person already is


STAFF = (
    Person("marisol", "Marisol", "manager", "1111"),
    Person("beto", "Beto", "cashier", "2222"),
    Person("ana", "Ana", "waiter", "3333", seed_name="Ana"),
    Person("chuy", "Chuy", "kitchen", "4444"),
)
STAFF_BY_KEY = {p.key: p for p in STAFF}


@dataclass(frozen=True)
class Device:
    key: str
    name: str
    platform: str
    folio_prefix: str
    last_seen: dt.datetime


DEVICES = (
    Device("caja", "Caja", "windows", "A", at(14, 5)),
    Device("mesero", "Tablet meseros", "android", "B", at(14, 6)),
)
DEVICE_PAIRED_AT = at(9, day=DAY - dt.timedelta(days=30))
DEVICE_PAIRED_BY = MANAGER_USER  # app_user key: a person with a login pairs devices
APP_VERSION = "0.1.0"

# --- floor and stations ----------------------------------------------------------------------


@dataclass(frozen=True)
class Station:
    key: str
    name: str
    kind: str  # kitchen | bar | other


STATIONS = (Station("cocina", "Cocina", "kitchen"), Station("barra", "Barra", "bar"))
# Where a category's tickets print; a category not listed prints in the kitchen.
STATION_BY_CATEGORY = {"Bebidas": "barra"}


def station_of(code: str) -> str:
    return STATION_BY_CATEGORY.get(MENU[code].category, "cocina")


@dataclass(frozen=True)
class Table:
    label: str
    seats: int
    sort_order: int

    @property
    def key(self) -> str:
        return f"table:{self.label}"


@dataclass(frozen=True)
class Area:
    key: str
    name: str
    sort_order: int
    tables: tuple[Table, ...]


AREAS = (
    Area("salon", "Salón", 1, tuple(Table(str(n), 4, n) for n in range(1, 7))),
    Area("terraza", "Terraza", 2, tuple(Table(f"T{n}", 2, n) for n in range(1, 4))),
)

# --- menu ------------------------------------------------------------------------------------

MENU = {m.code: m for m in r.MENU}
# The SR-era "modifier" items (extra queso, extra aguacate) are options of a modifier group in
# Tamal, not things a waiter sells on their own.
POS_MENU = tuple(m for m in r.MENU if m.kind != "modifier")
CATEGORIES = tuple(dict.fromkeys(m.category for m in POS_MENU))
SHORT_NAMES = {
    "P001": "PASTOR",
    "P002": "BISTEC",
    "P003": "SUADERO",
    "P009": "GRINGA",
    "P020": "QUESADILLA",
    "P040": "HORCHATA",
    "P048": "CORONA",
    "P060": "FLAN",
}

# #1544: what a waiter can tell a guest. Allergens are `tamal_contracts.catalog.Allergen` values;
# a dish with a description and no allergens is one the restaurant has not said about (the POS
# says "Sin información de alérgenos"), as is every dish not listed here.
DISH_INFO: dict[str, tuple[str, tuple[str, ...]]] = {
    "P001": (
        "Tortilla de maíz, cerdo al pastor, piña, cebolla y cilantro. "
        "Se sirven con salsa macha de cacahuate y ajonjolí.",
        ("peanut", "sesame"),
    ),
    "P009": ("Tortilla de harina, queso Oaxaca, cerdo al pastor y piña.", ("milk", "gluten")),
    "P020": ("Tortilla de maíz hecha a mano y queso Oaxaca.", ("milk",)),
    "P025": ("Telera, cerdo al pastor, aguacate, jitomate, cebolla y frijol.", ("gluten",)),
    "P030": ("Aguacate, jitomate, cebolla, cilantro, chile serrano y limón; totopos de maíz.", ()),
    "P040": ("Arroz, leche, azúcar y canela.", ("milk",)),
    "P050": (
        "Cerveza clara, limón, sal, salsa inglesa, salsa picante y chile en polvo.",
        ("gluten", "fish"),
    ),
    "P060": ("Huevo, leche condensada, leche evaporada, queso crema y caramelo.", ("milk", "egg")),
    "P062": ("Masa de harina de trigo frita, azúcar y canela.", ("gluten",)),
}


def menu_price(code: str) -> int:
    """Gross centavos with IVA at Centro."""
    return MENU[code].price


@dataclass(frozen=True)
class Effect:
    ingredient: str
    qty_delta: Decimal


@dataclass(frozen=True)
class Option:
    key: str
    name: str
    price_delta: int = 0
    effects: tuple[Effect, ...] = ()


@dataclass(frozen=True)
class ModifierGroup:
    key: str
    name: str
    min_select: int
    max_select: int
    options: tuple[Option, ...]
    items: tuple[str, ...]  # menu item codes, asked in this order


_TACOS = tuple(m.code for m in POS_MENU if m.name.startswith("Tacos "))
MODIFIER_GROUPS = (
    # Required: an order of tacos is not complete until the waiter says which tortilla.
    ModifierGroup(
        "tortilla",
        "Tortilla",
        1,
        1,
        (
            Option("maiz", "Maíz"),
            Option(
                "harina",
                "Harina",
                500,
                (
                    Effect("tortilla_maiz", Decimal("-75")),
                    Effect("tortilla_harina", Decimal("70")),
                ),
            ),
        ),
        _TACOS,
    ),
    # The SR-era extras, at the same prices they had as items.
    ModifierGroup(
        "extras",
        "Extras",
        0,
        3,
        (
            Option("queso", "Queso", MENU["P070"].price, (Effect("queso_oaxaca", Decimal("30")),)),
            Option(
                "aguacate", "Aguacate", MENU["P071"].price, (Effect("aguacate", Decimal("40")),)
            ),
        ),
        tuple(dict.fromkeys(dish for dish, _ in r.MODIFIER_LINKS)),
    ),
    # Required: an agua is chica or grande.
    ModifierGroup(
        "tamano",
        "Tamaño",
        1,
        1,
        (
            Option("chica", "Chica"),
            Option(
                "grande",
                "Grande",
                1000,
                (Effect("leche", Decimal("60")), Effect("azucar", Decimal("15"))),
            ),
        ),
        ("P040", "P041", "P042"),
    ),
)
GROUP_BY_KEY = {g.key: g for g in MODIFIER_GROUPS}


def groups_of(code: str) -> tuple[str, ...]:
    return tuple(g.key for g in MODIFIER_GROUPS if code in g.items)


def option_of(group: str, option: str) -> Option:
    return next(o for o in GROUP_BY_KEY[group].options if o.key == option)


# --- inventory -------------------------------------------------------------------------------


@dataclass(frozen=True)
class StorageArea:
    key: str
    name: str
    kind: str  # kitchen | bar | storeroom | other
    sort_order: int


STORAGE_AREAS = (
    StorageArea("cocina", "Refrigerador de cocina", "kitchen", 1),
    StorageArea("barra", "Barra", "bar", 2),
    StorageArea("bodega", "Bodega", "storeroom", 3),
)
_AREA_BY_CATEGORY = {
    "carnes": "cocina",
    "lácteos": "cocina",
    "verdura": "cocina",
    "fruta": "cocina",
    "preparados": "cocina",
    "tortillería": "cocina",
    "bebidas": "barra",
}


def storage_of(ingredient: str) -> str:
    if ingredient == r.SALSA_VERDE:
        return "cocina"
    return _AREA_BY_CATEGORY.get(INGREDIENTS[ingredient].category, "bodega")


INGREDIENTS = {i.key: i for i in r.INGREDIENTS}


@dataclass(frozen=True)
class Stock:
    on_hand: Decimal
    min_qty: Decimal
    max_qty: Decimal


def _s(on_hand: str, low: str, high: str) -> Stock:
    return Stock(Decimal(on_hand), Decimal(low), Decimal(high))


# On hand at Centro when this morning's count started (8:00), in base units: what the count
# expected. `on_hand` adds what moved since. Ingredients not listed have no level set yet.
STOCK = {
    "pastor": _s("12400", "5000", "20000"),
    "bistec": _s("6300", "3000", "15000"),
    "suadero": _s("3000", "2000", "15000"),
    "tortilla_maiz": _s("5400", "2000", "8000"),
    "tortilla_harina": _s("1500", "600", "2400"),
    "queso_oaxaca": _s("3100", "2000", "6000"),
    "aguacate": _s("1200", "3000", "8000"),  # below its minimum
    "pina": _s("-300", "1500", "5000"),  # below zero: sold more than was received
    "cebolla": _s("3500", "2000", "6000"),
    "tomate_verde": _s("6200", "2000", "8000"),
    "serrano": _s("650", "300", "1500"),
    "cilantro": _s("900", "500", "2000"),
    "ajo": _s("700", "300", "1500"),
    "sal": _s("4200", "1000", "5000"),
    "limon": _s("2500", "1000", "5000"),
    "corona": _s("131", "48", "240"),
    "arroz": _s("7000", "2000", "10000"),
    "leche": _s("6000", "4000", "12000"),
    "azucar": _s("4500", "2000", "10000"),
    r.SALSA_VERDE: _s("1500", "2000", "6000"),  # below its minimum until the batch
}
LAST_COUNTED_AT = at(8, 0, DAY - dt.timedelta(days=2))

# This morning's count of the kitchen fridge, with a planted shortage: 2 kg of bistec missing.
# Closing it set stock to what was counted (a count_adjustment each). Piña was not counted.
COUNT_STARTED_AT, COUNT_CLOSED_AT = at(8, 0), at(8, 40)


def last_counted_at(key: str) -> dt.datetime:
    """This morning's count for what it covered, the count before for the rest."""
    return COUNT_CLOSED_AT if key in COUNTED else LAST_COUNTED_AT


COUNTED = {
    "pastor": Decimal("12400"),
    "bistec": Decimal("4300"),
    "tortilla_maiz": Decimal("5350"),
    "tortilla_harina": Decimal("1500"),
    "queso_oaxaca": Decimal("3050"),
    "aguacate": Decimal("1200"),
}


@dataclass(frozen=True)
class Waste:
    key: str
    subject: str  # ingredient key or menu item code
    subject_kind: str  # ingredient | menu_item
    qty: Decimal
    unit: str
    reason: str
    source: str  # erp | void
    when: dt.datetime
    by: str | None  # staff key
    note: str | None = None


WASTE = (
    # The Corona voided after the bar opened it (open order, line 4).
    Waste("void", "P048", "menu_item", Decimal("1"), "pza", "returned", "void", at(13, 55), None),
    Waste(
        "aguacate",
        "aguacate",
        "ingredient",
        Decimal("0.5"),
        "kg",
        "expired",
        "erp",
        at(10, 20),
        "chuy",
        "Se pasó de maduro",
    ),
)

# Four batches of salsa verde: 4 kg expected, 3.8 kg came out of the pot.
PRODUCTION_BATCHES = Decimal("4")
PRODUCED_QTY = Decimal("3800")
PRODUCED_AT = at(10, 0)

# Sold through the trompo since the last count, more piña than was on the shelf: the system
# cannot know what was really there, so it says below zero until someone counts.
SOLD_SINCE_COUNT = {"pina": Decimal("1500")}

# --- purchasing ------------------------------------------------------------------------------


@dataclass(frozen=True)
class PurchaseLine:
    key: str
    description: str
    ingredient: str | None
    qty: Decimal
    unit: str
    unit_price: Decimal  # pesos per `unit`, IVA excluded
    qty_base: Decimal | None


@dataclass(frozen=True)
class Purchase:
    key: str
    supplier: str
    status: str  # draft | confirmed
    capture: str  # manual | cfdi | photo
    with_iva: bool
    lines: tuple[PurchaseLine, ...]
    received_at: dt.datetime | None = None


# The suadero went up 20 % this morning: $185 to $222 per kg (the alert, the price history and
# the dish costs all follow from this one purchase). Suadero because no older test invoice has it.
PRICE_RISE = "suadero"
OLD_PRICE, NEW_PRICE = INGREDIENTS[PRICE_RISE].price, Decimal("222")
PURCHASES = (
    Purchase(
        "1",
        "carnes",
        "confirmed",
        "manual",
        False,
        (
            PurchaseLine(
                "1",
                "Suadero",
                PRICE_RISE,
                Decimal("10"),
                "kg",
                NEW_PRICE,
                Decimal("10000"),
            ),
        ),
        received_at=at(9, 15),
    ),
    Purchase(
        "2",
        "bebidas",
        "draft",
        "cfdi",
        True,
        (
            PurchaseLine(
                "2",
                "CERVEZA CORONA 355ML C/24",
                "corona",
                Decimal("10"),
                "caja",
                Decimal("432"),
                Decimal("240"),
            ),
            # Ice is not an ingredient: the line stays unmatched until someone decides.
            PurchaseLine("3", "HIELO BOLSA 5KG", None, Decimal("4"), "pza", Decimal("30"), None),
        ),
    ),
)
CAPTURES_USED, CAPTURE_CAP = 3, 30
# Weekdays each supplier delivers (1 = Monday); the market has no route, someone goes.
DELIVERY_DAYS = {"carnes": (2, 5), "abasto": (), "bebidas": (3,)}
# A box of 24 for the bottled drinks; everything else is bought by kg, l or piece.
CASE_OF_24 = frozenset({"coca", "coca_light", "sprite", "mineral", "agua_natural", "corona"})

# --- the cash shift and its orders -----------------------------------------------------------

SHIFT_OPENED_AT = at(11, 30)
OPENING_FLOAT = 150000


@dataclass(frozen=True)
class CashMovement:
    key: str
    kind: str  # cash_in | cash_out | correction
    amount: int
    reason: str
    note: str
    when: dt.datetime
    authorized_by: str | None = None
    corrects: str | None = None
    expense_category: str | None = None


CASH_MOVEMENTS = (
    CashMovement(
        "1",
        "cash_out",
        350000,
        "supplies",
        "Hielo (se capturó un cero de más)",
        at(12, 30),
        expense_category="insumos",
    ),
    CashMovement(
        "2",
        "correction",
        315000,
        "typo",
        "Eran $350, no $3,500",
        at(12, 34),
        authorized_by="marisol",
        corrects="1",
    ),
)


@dataclass(frozen=True)
class Mod:
    group: str
    option: str


@dataclass(frozen=True)
class Void:
    when: dt.datetime
    by: str
    authorized_by: str
    reason: str
    was_prepared: bool


@dataclass(frozen=True)
class Line:
    key: str
    code: str
    qty: Decimal
    minute: int  # taken at 13:<minute> (the closed order's at 12:<minute>)
    check: int = 1
    mods: tuple[Mod, ...] = ()
    sent: bool = True
    note: str | None = None
    void: Void | None = None


@dataclass(frozen=True)
class Payment:
    key: str
    check: int
    method: str  # cash | card | transfer
    amount: int | None  # None = what the check still owes
    tip: int
    when: dt.datetime
    tendered: int | None = None
    reference: str | None = None


@dataclass(frozen=True)
class Order:
    key: str
    folio: str
    table: str
    guests: int
    status: str
    opened_at: dt.datetime
    updated_at: dt.datetime
    lines: tuple[Line, ...]
    checks: int = 1
    hour: int = 13  # lines are taken at <hour>:<minute>
    closed_at: dt.datetime | None = None
    discount_pct: Decimal | None = None
    discount_at: dt.datetime | None = None
    split_at: dt.datetime | None = None
    payments: tuple[Payment, ...] = field(default=())


MAIZ, HARINA = Mod("tortilla", "maiz"), Mod("tortilla", "harina")

# Table 4, still eating. The Corona was voided after the bar opened it; the flan is not sent.
OPEN_ORDER = Order(
    key="open",
    folio="B-0017",
    table="4",
    guests=3,
    status="open",
    opened_at=at(13, 40),
    updated_at=at(13, 58),
    lines=(
        Line("open:1", "P001", Decimal("4"), 41, mods=(MAIZ,)),
        Line("open:2", "P002", Decimal("2"), 41, mods=(HARINA,), note="Sin cebolla"),
        Line("open:3", "P040", Decimal("3"), 42, mods=(Mod("tamano", "grande"),)),
        Line(
            "open:4",
            "P048",
            Decimal("1"),
            50,
            void=Void(at(13, 55), "ana", "marisol", "customer_changed_mind", True),
        ),
        Line("open:5", "P060", Decimal("1"), 57, sent=False),
    ),
)

# Table 2: $1,111.11 less a 10 % promo is $1,000.00, split in three equal checks that cannot be
# equal: 333.34 + 333.33 + 333.33. Paid cash with a tip, card with a tip, and cash plus transfer.
CLOSED_ORDER = Order(
    key="closed",
    folio="B-0012",
    table="2",
    guests=3,
    status="closed",
    opened_at=at(12, 5),
    updated_at=at(13, 20),
    closed_at=at(13, 20),
    checks=3,
    hour=12,
    discount_pct=Decimal("10"),
    discount_at=at(13, 10),
    split_at=at(13, 9),
    lines=(
        Line("closed:1", "P009", Decimal("4"), 6),
        Line("closed:2", "P002", Decimal("4"), 6, mods=(MAIZ,)),
        Line("closed:3", "P048", Decimal("4"), 7),
        # 340.00 + 300.00 + 180.00 = 820.00; this line brings the gross to 1,111.11
        Line("closed:4", "P001", Decimal("4.478616"), 8, mods=(MAIZ,), note="Orden por peso"),
    ),
    payments=(
        Payment("1", 1, "cash", None, 5000, at(13, 15), tendered=40000),
        Payment("2", 2, "card", None, 3333, at(13, 17), reference="4821"),
        Payment("3a", 3, "cash", 20000, 0, at(13, 18), tendered=20000),
        Payment("3b", 3, "transfer", None, 0, at(13, 19), reference="SPEI 0912"),
    ),
)
ORDERS = (OPEN_ORDER, CLOSED_ORDER)

# --- finance ---------------------------------------------------------------------------------


@dataclass(frozen=True)
class ExpenseCategory:
    key: str
    name: str
    kind: str  # fixed | variable


EXPENSE_CATEGORIES = (
    ExpenseCategory("renta", "Renta", "fixed"),
    ExpenseCategory("servicios", "Luz, agua y gas", "fixed"),
    ExpenseCategory("mantenimiento", "Mantenimiento", "variable"),
    ExpenseCategory("insumos", "Insumos varios", "variable"),
)


@dataclass(frozen=True)
class Expense:
    key: str
    category: str
    amount: int
    day: dt.date
    method: str
    description: str
    by: str
    when: dt.datetime
    cash_movement: str | None = None


EXPENSES = (
    Expense("hielo", "insumos", 35000, DAY, "cash", "Hielo", "beto", at(12, 30), "1"),
    Expense(
        "plomero",
        "mantenimiento",
        120000,
        DAY - dt.timedelta(days=1),
        "transfer",
        "Plomero: fuga en la tarja",
        "marisol",
        at(17, 0, DAY - dt.timedelta(days=1)),
    ),
)


@dataclass(frozen=True)
class Recurring:
    key: str
    category: str
    name: str
    amount: int


RECURRING = (
    Recurring("renta", "renta", "Renta del local", 3000000),
    Recurring("luz", "servicios", "Luz", 650000),
)
RECURRING_SINCE = dt.date(2026, 1, 1)

# Last week's payroll for Centro.
PAYROLL_WEEK = (dt.date(2026, 11, 23), dt.date(2026, 11, 29))
PAYROLL_AMOUNT = 2850000


# --- stock movements -------------------------------------------------------------------------


@dataclass(frozen=True)
class Movement:
    key: str
    ingredient: str
    kind: str  # app.stock_movement_kind
    qty: Decimal  # base units, signed
    when: dt.datetime
    source_type: str  # order_line | purchase | production | waste | stock_count | adjustment
    source: str  # pos_id key of what caused it
    by: str | None = None  # staff key
    note: str | None = None
    line: str | None = None  # pos_id key of the order, purchase or count line it came from


def _sales(order: Order, when: dt.datetime) -> list[Movement]:
    """What an order's lines take out of stock: each dish's recipe plus its modifiers' effects,
    times the quantity, one movement per line and ingredient. A voided line takes nothing."""
    moves = []
    for line in order.lines:
        if line.void:
            continue
        used: dict[str, Decimal] = {}
        for key, qty in MENU[line.code].recipe:
            used[key] = used.get(key, Decimal(0)) + Decimal(qty)
        for mod in line.mods:
            for e in option_of(mod.group, mod.option).effects:
                used[e.ingredient] = used.get(e.ingredient, Decimal(0)) + e.qty_delta
        moves += [
            Movement(
                f"sale:{line.key}:{key}",
                key,
                "sale",
                (-qty * line.qty).quantize(Decimal("0.000001")),  # numeric(18, 6)
                when,
                "order_line",
                f"order:{order.key}",
                line=f"line:{line.key}",
            )
            for key, qty in used.items()
            if qty
        ]
    return moves


def _story() -> list[Movement]:
    """What moved stock since the last count, besides the opening balances, in time order."""
    yesterday = DAY - dt.timedelta(days=1)
    moves = [
        Movement(
            f"sold:{key}",
            key,
            "sale",
            -qty,
            at(21, 0, yesterday),
            "order_line",
            f"sales:{yesterday}",
        )
        for key, qty in SOLD_SINCE_COUNT.items()
    ]
    moves += [
        Movement(
            f"count:{key}",
            key,
            "count_adjustment",
            counted - STOCK[key].on_hand,
            COUNT_CLOSED_AT,
            "stock_count",
            "count:1",
            "marisol",
        )
        for key, counted in COUNTED.items()
        if counted != STOCK[key].on_hand
    ]
    purchase = PURCHASES[0].lines[0]
    moves.append(
        Movement(
            "1",
            PRICE_RISE,
            "purchase",
            purchase.qty_base or Decimal(0),
            PURCHASES[0].received_at or at(9),
            "purchase",
            "purchase:1",
            "marisol",
            line="pl:1",
        )
    )
    moves += [
        Movement(
            f"p{n}",
            key,
            "production_out",
            -Decimal(qty) * PRODUCTION_BATCHES,
            PRODUCED_AT,
            "production",
            "prod:salsa_verde",
            "chuy",
        )
        for n, (key, qty) in enumerate(r.SALSA_VERDE_RECIPE, 1)
    ]
    moves.append(
        Movement(
            "p_in",
            r.SALSA_VERDE,
            "production_in",
            PRODUCED_QTY,
            PRODUCED_AT,
            "production",
            "prod:salsa_verde",
            "chuy",
        )
    )
    moves += [
        Movement(
            f"waste:{w.key}",
            w.subject if w.subject_kind == "ingredient" else "corona",
            "waste",
            -(w.qty * 1000 if w.unit in ("kg", "l") else w.qty),
            w.when,
            "waste",
            f"waste:{w.key}",
            w.by,
            "Línea anulada ya preparada" if w.source == "void" else w.note,
        )
        for w in WASTE
    ]
    moves += _sales(CLOSED_ORDER, at(12, 7))
    return sorted(moves, key=lambda m: m.when)


def movements() -> list[Movement]:
    """Every stock movement at Centro: an opening balance at the last count for each ingredient
    with stock, then the story. What moved before this morning's count adds up to `STOCK`."""
    story = _story()
    openings = []
    for key, stock in STOCK.items():
        before = sum(
            (m.qty for m in story if m.ingredient == key and m.when < COUNT_STARTED_AT),
            Decimal(0),
        )
        opening = stock.on_hand - before
        assert opening > 0, f"{key}: more went out before the count than there was"
        openings.append(
            Movement(
                f"open:{key}",
                key,
                "opening_balance",
                opening,
                LAST_COUNTED_AT,
                "stock_count",
                "count:opening",
                "chuy",
            )
        )
    return openings + story


def on_hand(key: str) -> Decimal:
    """On hand now (14:00): the sum of its movements."""
    return sum((m.qty for m in movements() if m.ingredient == key), Decimal(0))
