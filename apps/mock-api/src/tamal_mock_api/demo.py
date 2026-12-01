"""The demo restaurant: 'Taquería El Güero', one location, one ordinary Tuesday.

Every example the mock API returns is built here from the contract models, so an example that
breaks the contract fails at import. Order amounts come from `tamal_contracts.money`, never
typed by hand. Ids are stable (uuid5 of a name) so a client can hard-code them in a test.

Demo PINs (mock only): Marisol 1111 (manager), Beto 2222 (cashier), Ana 3333 (waiter),
Chuy 4444 (kitchen).
"""

import base64
import datetime as dt
import hashlib
from decimal import Decimal
from uuid import UUID, uuid5

from pydantic import JsonValue

from tamal_contracts import catalog as c
from tamal_contracts import finance as f
from tamal_contracts import identity as i
from tamal_contracts import inventory as inv
from tamal_contracts import pos as p
from tamal_contracts import purchasing as pu
from tamal_contracts.common import BaseUnit
from tamal_contracts.money import compute_order, expected_cash
from tamal_contracts.permissions import Role, permissions_of
from tamal_contracts.sync import PosSettings, PosSnapshot

_NS = UUID("7a3a1e00-0000-4000-8000-000000000000")
TZ = dt.timezone(dt.timedelta(hours=-6))
TODAY = dt.date(2026, 12, 1)
D = Decimal


def uid(name: str) -> UUID:
    return uuid5(_NS, name)


def at(hour: int, minute: int = 0, day: dt.date = TODAY) -> dt.datetime:
    return dt.datetime(day.year, day.month, day.day, hour, minute, tzinfo=TZ)


TENANT = i.TenantRef(id=uid("tenant"), name="Taquería El Güero")
LOC = uid("loc:centro")
DEVICE = uid("device:caja")
DEVICE_2 = uid("device:mesero")
OWNER_USER = i.UserRef(id=uid("user:owner"), name="Güero", email="dueno@example.com")

# Settings ------------------------------------------------------------------------------------


def _reasons(*pairs: tuple[str, str]) -> list[i.ReasonOption]:
    return [i.ReasonOption(code=code, label_es=label) for code, label in pairs]


SETTINGS = i.TenantSettings(
    default_tax_rate=D("0.16"),
    target_food_cost_pct=D("32"),
    card_fee_pct=D("3.5"),
    tip_presets_pct=[D("10"), D("15"), D("20")],
    variance_tolerance_pct=D("3"),
    void_reasons=_reasons(
        ("customer_changed_mind", "El cliente cambió de opinión"),
        ("wrong_item", "Se capturó mal"),
        ("out_of_stock", "Se acabó"),
        ("quality", "Problema de calidad"),
    ),
    discount_reasons=_reasons(
        ("house", "Cortesía de la casa"),
        ("complaint", "Queja del cliente"),
        ("staff_meal", "Comida de personal"),
        ("promo", "Promoción"),
    ),
    cash_movement_reasons=_reasons(
        ("supplier_payment", "Pago a proveedor"),
        ("supplies", "Compra de insumos"),
        ("tips_payout", "Reparto de propinas"),
        ("bank_deposit", "Depósito al banco"),
        ("change_fund", "Cambio"),
        ("typo", "Error de captura"),
    ),
    waste_reasons=_reasons(
        ("expired", "Caducó"),
        ("dropped", "Se cayó"),
        ("prep_error", "Error de preparación"),
        ("returned", "Lo devolvió el cliente"),
    ),
    version=1,
)

LOCATION = i.Location(
    id=LOC,
    name="Centro",
    timezone="America/Mexico_City",
    address="Av. Juárez 123, Centro, Guadalajara, Jal.",
    business_day_cutoff=dt.time(5, 0),
    closed_weekdays=[1],
    receipt=i.ReceiptHeader(
        legal_name="Taquería El Güero S.A. de C.V.",
        rfc="TEG200101AAA",
        address="Av. Juárez 123, Centro, Guadalajara, Jal.",
        footer="¡Gracias por su visita!",
    ),
    version=1,
)

POS_SETTINGS = PosSettings(
    default_tax_rate=SETTINGS.default_tax_rate,
    tip_presets_pct=SETTINGS.tip_presets_pct,
    void_reasons=SETTINGS.void_reasons,
    discount_reasons=SETTINGS.discount_reasons,
    cash_movement_reasons=SETTINGS.cash_movement_reasons,
    waste_reasons=SETTINGS.waste_reasons,
    min_app_version="0.1.0",
)

# People and devices --------------------------------------------------------------------------

_PEOPLE = [
    ("marisol", "Marisol", Role.manager, "1111"),
    ("beto", "Beto", Role.cashier, "2222"),
    ("ana", "Ana", Role.waiter, "3333"),
    ("chuy", "Chuy", Role.kitchen, "4444"),
]
MARISOL, BETO, ANA, CHUY = (uid(f"staff:{key}") for key, *_ in _PEOPLE)


def pin_verifier(pin: str, salt: bytes, iterations: int = 100_000) -> i.PinVerifier:
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, iterations)
    return i.PinVerifier(
        iterations=iterations,
        salt_b64=base64.b64encode(salt).decode(),
        hash_b64=base64.b64encode(digest).decode(),
    )


STAFF = [
    i.Staff(
        id=uid(f"staff:{key}"),
        display_name=name,
        role=role,
        location_ids=[LOC],
        is_active=True,
        has_pin=True,
        version=1,
    )
    for key, name, role, _ in _PEOPLE
]
POS_STAFF = [
    i.PosStaff(
        id=uid(f"staff:{key}"),
        display_name=name,
        role=role,
        permissions=permissions_of(role),
        is_active=True,
        pin=pin_verifier(pin, uid(f"salt:{key}").bytes),
    )
    for key, name, role, pin in _PEOPLE
]

DEVICES = [
    i.Device(
        id=DEVICE,
        name="Caja",
        location_id=LOC,
        platform=i.DevicePlatform.windows,
        app_version="0.1.0",
        folio_prefix="A",
        paired_at=at(9, day=TODAY - dt.timedelta(days=30)),
        paired_by=MARISOL,
        last_seen_at=at(14, 5),
    ),
    i.Device(
        id=DEVICE_2,
        name="Tablet meseros",
        location_id=LOC,
        platform=i.DevicePlatform.android,
        app_version="0.1.0",
        folio_prefix="B",
        paired_at=at(9, day=TODAY - dt.timedelta(days=30)),
        paired_by=MARISOL,
        last_seen_at=at(14, 6),
    ),
]


def me(role: Role = Role.owner) -> i.Me:
    staff_id = next((s.id for s in STAFF if s.role is role), None)
    return i.Me(
        user=OWNER_USER
        if role is Role.owner
        else i.UserRef(id=uid(f"user:{role}"), name=role.title()),
        tenant=TENANT,
        role=role,
        permissions=permissions_of(role),
        all_locations=role in (Role.owner, Role.admin),
        locations=[i.LocationRef(id=LOC, name=LOCATION.name)],
        staff_id=staff_id,
    )


# Menu ----------------------------------------------------------------------------------------

KITCHEN, BAR = uid("station:cocina"), uid("station:barra")
STATIONS = [
    c.Station(id=KITCHEN, location_id=LOC, name="Cocina", kind=c.StationKind.kitchen, version=1),
    c.Station(id=BAR, location_id=LOC, name="Barra", kind=c.StationKind.bar, version=1),
]

AREAS = [
    c.Area(id=uid("area:salon"), location_id=LOC, name="Salón", sort_order=1, version=1),
    c.Area(id=uid("area:terraza"), location_id=LOC, name="Terraza", sort_order=2, version=1),
]
TABLES = [
    c.Table(
        id=uid(f"table:{n}"),
        area_id=uid("area:salon"),
        label=str(n),
        seats=4,
        sort_order=n,
        version=1,
    )
    for n in range(1, 7)
] + [
    c.Table(
        id=uid(f"table:T{n}"),
        area_id=uid("area:terraza"),
        label=f"T{n}",
        seats=2,
        sort_order=n,
        version=1,
    )
    for n in range(1, 4)
]

CAT_TACOS, CAT_DRINKS, CAT_DESSERTS = uid("cat:tacos"), uid("cat:bebidas"), uid("cat:postres")
CATEGORIES = [
    c.MenuCategory(id=CAT_TACOS, name="Tacos", sort_order=1, version=1),
    c.MenuCategory(id=CAT_DRINKS, name="Bebidas", sort_order=2, version=1),
    c.MenuCategory(id=CAT_DESSERTS, name="Postres", sort_order=3, version=1),
]

ING = {
    key: uid(f"ing:{key}")
    for key in (
        "pastor",
        "asada",
        "tortilla_maiz",
        "tortilla_harina",
        "queso",
        "aguacate",
        "pina",
        "cerveza",
        "horchata",
        "arroz",
        "leche",
        "azucar",
    )
}

G_TORTILLA, G_EXTRAS, G_SIZE = uid("mod:tortilla"), uid("mod:extras"), uid("mod:tamano")
O_MAIZ, O_HARINA = uid("opt:maiz"), uid("opt:harina")
O_QUESO, O_AGUACATE = uid("opt:queso"), uid("opt:aguacate")
O_CHICA, O_GRANDE = uid("opt:chica"), uid("opt:grande")
MODIFIER_GROUPS = [
    c.ModifierGroup(
        id=G_TORTILLA,
        name="Tortilla",
        min_select=1,
        max_select=1,
        version=1,
        options=[
            c.ModifierOption(id=O_MAIZ, name="Maíz", sort_order=1),
            c.ModifierOption(
                id=O_HARINA,
                name="Harina",
                price_delta=500,
                sort_order=2,
                ingredient_effects=[
                    c.IngredientEffect(ingredient_id=ING["tortilla_maiz"], qty_delta=D("-2")),
                    c.IngredientEffect(ingredient_id=ING["tortilla_harina"], qty_delta=D("1")),
                ],
            ),
        ],
    ),
    c.ModifierGroup(
        id=G_EXTRAS,
        name="Extras",
        min_select=0,
        max_select=3,
        version=1,
        options=[
            c.ModifierOption(
                id=O_QUESO,
                name="Queso",
                price_delta=1500,
                sort_order=1,
                ingredient_effects=[
                    c.IngredientEffect(ingredient_id=ING["queso"], qty_delta=D("30"))
                ],
            ),
            c.ModifierOption(
                id=O_AGUACATE,
                name="Aguacate",
                price_delta=2000,
                sort_order=2,
                ingredient_effects=[
                    c.IngredientEffect(ingredient_id=ING["aguacate"], qty_delta=D("40"))
                ],
            ),
        ],
    ),
    c.ModifierGroup(
        id=G_SIZE,
        name="Tamaño",
        min_select=1,
        max_select=1,
        version=1,
        options=[
            c.ModifierOption(id=O_CHICA, name="Chica", sort_order=1),
            c.ModifierOption(
                id=O_GRANDE,
                name="Grande",
                price_delta=1000,
                sort_order=2,
                ingredient_effects=[
                    c.IngredientEffect(ingredient_id=ING["horchata"], qty_delta=D("250"))
                ],
            ),
        ],
    ),
]


def _item(
    key: str,
    name: str,
    cat: UUID,
    price: int,
    station: UUID,
    *,
    kind: c.MenuItemKind = c.MenuItemKind.dish,
    groups: tuple[UUID, ...] = (),
    short: str | None = None,
    recipe: bool = True,
    order: int = 0,
) -> c.MenuItem:
    return c.MenuItem(
        id=uid(f"item:{key}"),
        name=name,
        short_name=short,
        category_id=cat,
        kind=kind,
        price=price,
        tax_rate=D("0.16"),
        station_id=station,
        modifier_group_ids=list(groups),
        sort_order=order,
        has_recipe=recipe,
        version=1,
    )


MENU_ITEMS = [
    _item(
        "pastor",
        "Taco al pastor",
        CAT_TACOS,
        2800,
        KITCHEN,
        groups=(G_TORTILLA, G_EXTRAS),
        short="PASTOR",
        order=1,
    ),
    _item(
        "asada",
        "Taco de asada",
        CAT_TACOS,
        3500,
        KITCHEN,
        groups=(G_TORTILLA, G_EXTRAS),
        short="ASADA",
        order=2,
    ),
    _item(
        "gringa", "Gringa", CAT_TACOS, 6500, KITCHEN, groups=(G_EXTRAS,), short="GRINGA", order=3
    ),
    _item(
        "quesadilla", "Quesadilla", CAT_TACOS, 4500, KITCHEN, short="QUESA", recipe=False, order=4
    ),
    _item(
        "horchata",
        "Agua de horchata",
        CAT_DRINKS,
        3000,
        BAR,
        kind=c.MenuItemKind.drink,
        groups=(G_SIZE,),
        short="HORCH",
        order=1,
    ),
    _item(
        "cerveza",
        "Cerveza",
        CAT_DRINKS,
        5500,
        BAR,
        kind=c.MenuItemKind.drink,
        short="CERV",
        order=2,
    ),
    _item(
        "flan", "Flan napolitano", CAT_DESSERTS, 4800, KITCHEN, short="FLAN", recipe=False, order=1
    ),
]
ITEM = {m.id: m for m in MENU_ITEMS}


def item_id(key: str) -> UUID:
    return uid(f"item:{key}")


# Orders --------------------------------------------------------------------------------------

SHIFT = uid("shift:beto")
_ZERO = p.Totals(subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
_NO_AMOUNTS = p.LineAmounts(gross=0, discount=0, net=0, tax=0)


def _line(
    key: str,
    item_key: str,
    qty: str,
    check: UUID,
    minute: int,
    *,
    mods: tuple[tuple[UUID, UUID, str, int], ...] = (),
    sent: bool = True,
    void: p.LineVoid | None = None,
    note: str | None = None,
) -> p.OrderLine:
    item = ITEM[item_id(item_key)]
    return p.OrderLine(
        id=uid(f"line:{key}"),
        menu_item_id=item.id,
        name=item.name,
        qty=D(qty),
        unit_price=item.price,
        tax_rate=item.tax_rate,
        check_id=check,
        station_id=item.station_id,
        note=note,
        modifiers=[
            p.LineModifier(group_id=g, option_id=o, name=n, price_delta=d) for g, o, n, d in mods
        ],
        created_at=at(13, minute),
        created_by=ANA,
        device_id=DEVICE_2,
        sent_at=at(13, minute + 1) if sent else None,
        void=void,
        amounts=_NO_AMOUNTS,
    )


def _event(
    key: str,
    kind: p.OrderEventKind,
    when: dt.datetime,
    by: UUID,
    data: dict[str, JsonValue] | None = None,
) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(f"event:{key}"), kind=kind, at=when, by=by, device_id=DEVICE_2, data=data or {}
    )


def _open_order() -> p.Order:
    """Table 4: still eating. One line voided after the kitchen made it."""
    check = uid("check:open:1")
    return compute_order(
        p.Order(
            id=uid("order:open"),
            location_id=LOC,
            business_date=TODAY,
            folio="B-0017",
            channel=p.OrderChannel.dine_in,
            table_id=uid("table:4"),
            table_label="4",
            guests=3,
            status=p.OrderStatus.open,
            opened_at=at(13, 40),
            opened_by=ANA,
            assigned_to=ANA,
            device_id=DEVICE_2,
            updated_at=at(13, 58),
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=_ZERO)],
            lines=[
                _line("open:1", "pastor", "4", check, 41, mods=((G_TORTILLA, O_MAIZ, "Maíz", 0),)),
                _line(
                    "open:2",
                    "asada",
                    "2",
                    check,
                    41,
                    mods=(
                        (G_TORTILLA, O_HARINA, "Harina", 500),
                        (G_EXTRAS, O_QUESO, "Queso", 1500),
                    ),
                    note="Sin cebolla",
                ),
                _line(
                    "open:3", "horchata", "3", check, 42, mods=((G_SIZE, O_GRANDE, "Grande", 1000),)
                ),
                _line(
                    "open:4",
                    "cerveza",
                    "1",
                    check,
                    50,
                    void=p.LineVoid(
                        at=at(13, 55),
                        by=ANA,
                        authorized_by=MARISOL,
                        reason_code="customer_changed_mind",
                        was_prepared=True,
                    ),
                ),
                _line("open:5", "flan", "1", check, 57, sent=False),
            ],
            events=[
                _event("open:opened", p.OrderEventKind.opened, at(13, 40), ANA),
                _event("open:sent", p.OrderEventKind.sent, at(13, 42), ANA),
            ],
            totals=_ZERO,
        )
    )


def _closed_order() -> p.Order:
    """Table 2: $1,000.00 after a 10 % discount, split in 3 equal checks, paid cash and card
    with tips. The three checks are 333.34 + 333.33 + 333.33."""
    checks = [uid(f"check:closed:{n}") for n in (1, 2, 3)]
    draft = p.Order(
        id=uid("order:closed"),
        location_id=LOC,
        business_date=TODAY,
        folio="B-0012",
        channel=p.OrderChannel.dine_in,
        table_id=uid("table:2"),
        table_label="2",
        guests=3,
        status=p.OrderStatus.closed,
        split_mode=p.SplitMode.equal,
        opened_at=at(12, 5),
        opened_by=ANA,
        assigned_to=ANA,
        device_id=DEVICE_2,
        closed_at=at(13, 20),
        updated_at=at(13, 20),
        # each fact that changed after the order was opened has its own clock
        changed_at=p.OrderChangedAt(split=at(13, 9), discount=at(13, 10)),
        discount=p.Discount(
            kind=p.DiscountKind.percent,
            percent=D("10"),
            reason_code="promo",
            at=at(13, 10),
            by=BETO,
            authorized_by=MARISOL,
        ),
        checks=[
            p.Check(
                id=cid,
                seq=n,
                status=p.CheckStatus.paid,
                totals=_ZERO,
                equal_part=p.EqualPart(part=n, parts=3),
            )
            for n, cid in enumerate(checks, 1)
        ],
        lines=[
            _line("closed:1", "gringa", "8", checks[0], 6),
            _line("closed:2", "asada", "10", checks[0], 6, mods=((G_TORTILLA, O_MAIZ, "Maíz", 0),)),
            _line("closed:3", "cerveza", "4", checks[0], 7),
            # 520.00 + 350.00 + 220.00 = 1,090.00; the next line brings it to 1,111.11
            _line("closed:4", "pastor", "0.753929", checks[0], 8, note="Orden por peso (demo)"),
        ],
        events=[
            _event("closed:opened", p.OrderEventKind.opened, at(12, 5), ANA),
            _event(
                "closed:split",
                p.OrderEventKind.split_changed,
                at(13, 9),
                BETO,
                data={"mode": "equal", "parts": 3},
            ),
            _event("closed:closed", p.OrderEventKind.closed, at(13, 20), BETO),
        ],
        totals=_ZERO,
    )
    priced = compute_order(draft)
    due = {check.id: check.totals.total for check in priced.checks}
    payments = [
        p.Payment(
            id=uid("pay:1"),
            check_id=checks[0],
            shift_id=SHIFT,
            method=p.PaymentMethod.cash,
            amount=due[checks[0]],
            tip=5000,
            tendered=40000,
            change=40000 - due[checks[0]] - 5000,
            created_at=at(13, 15),
            created_by=BETO,
            device_id=DEVICE,
        ),
        p.Payment(
            id=uid("pay:2"),
            check_id=checks[1],
            shift_id=SHIFT,
            method=p.PaymentMethod.card,
            amount=due[checks[1]],
            tip=3333,
            reference="4821",
            created_at=at(13, 17),
            created_by=BETO,
            device_id=DEVICE,
        ),
        p.Payment(
            id=uid("pay:3a"),
            check_id=checks[2],
            shift_id=SHIFT,
            method=p.PaymentMethod.cash,
            amount=20000,
            tendered=20000,
            change=0,
            created_at=at(13, 18),
            created_by=BETO,
            device_id=DEVICE,
        ),
        p.Payment(
            id=uid("pay:3b"),
            check_id=checks[2],
            shift_id=SHIFT,
            method=p.PaymentMethod.transfer,
            amount=due[checks[2]] - 20000,
            reference="SPEI 0912",
            created_at=at(13, 19),
            created_by=BETO,
            device_id=DEVICE,
        ),
    ]
    return compute_order(priced.model_copy(update={"payments": payments}))


OPEN_ORDER = _open_order()
CLOSED_ORDER = _closed_order()
ORDERS = [OPEN_ORDER, CLOSED_ORDER]


def order_summary(order: p.Order) -> p.OrderSummary:
    return p.OrderSummary(
        id=order.id,
        location_id=order.location_id,
        business_date=order.business_date,
        folio=order.folio,
        channel=order.channel,
        table_label=order.table_label,
        status=order.status,
        assigned_to=order.assigned_to,
        opened_at=order.opened_at,
        closed_at=order.closed_at,
        total=order.totals.total,
        tip=order.totals.tip,
        voided_lines=sum(1 for line in order.lines if line.void is not None),
        has_discount=order.totals.discount > 0,
        reopen_count=order.reopen_count,
        flags=order.flags,
    )


# Cash shift ----------------------------------------------------------------------------------

OPEN_SHIFT = p.Shift(
    id=SHIFT,
    location_id=LOC,
    device_id=DEVICE,
    business_date=TODAY,
    opened_at=at(11, 30),
    opened_by=BETO,
    opening_float=150000,
    status=p.ShiftStatus.open,
    updated_at=at(11, 30),
)
CASH_MOVEMENTS = [
    p.CashMovement(
        id=uid("cash:1"),
        shift_id=SHIFT,
        kind=p.CashMovementKind.cash_out,
        amount=350000,
        reason_code="supplies",
        note="Hielo (se capturó un cero de más)",
        created_at=at(12, 30),
        created_by=BETO,
        device_id=DEVICE,
    ),
    p.CashMovement(
        id=uid("cash:2"),
        shift_id=SHIFT,
        kind=p.CashMovementKind.correction,
        amount=315000,
        reason_code="typo",
        note="Eran $350, no $3,500",
        corrects_id=uid("cash:1"),
        created_at=at(12, 34),
        created_by=BETO,
        authorized_by=MARISOL,
        device_id=DEVICE,
    ),
]


def shift_report() -> p.ShiftReport:
    payments = [pay for pay in CLOSED_ORDER.payments if pay.reversal is None]
    by_method = []
    for method in p.PaymentMethod:
        mine = [pay for pay in payments if pay.method is method]
        if mine:
            by_method.append(
                p.MethodTotal(
                    method=method,
                    count=len(mine),
                    amount=sum(x.amount for x in mine),
                    tips=sum(x.tip for x in mine),
                )
            )
    cash = sum(x.amount + x.tip for x in payments if x.method is p.PaymentMethod.cash)
    return p.ShiftReport(
        shift=OPEN_SHIFT,
        cashier_name="Beto",
        orders_closed=1,
        orders_cancelled=0,
        orders_reopened=0,
        net_sales=CLOSED_ORDER.totals.total,
        tax=CLOSED_ORDER.totals.tax,
        tips=CLOSED_ORDER.totals.tip,
        discounts=CLOSED_ORDER.totals.discount,
        courtesies=0,
        voids_count=1,
        voids_amount=next(line.amounts.gross for line in OPEN_ORDER.lines if line.void is not None),
        by_method=by_method,
        cash_movements=CASH_MOVEMENTS,
        expected_cash=expected_cash(
            OPEN_SHIFT.opening_float, cash, 0, 350000, 0, corrections=315000
        ),
    )


def snapshot() -> PosSnapshot:
    return PosSnapshot(
        cursor="0",
        generated_at=at(14, 0),
        location=LOCATION,
        settings=POS_SETTINGS,
        menu_categories=CATEGORIES,
        menu_items=MENU_ITEMS,
        modifier_groups=MODIFIER_GROUPS,
        areas=AREAS,
        tables=TABLES,
        stations=STATIONS,
        staff=POS_STAFF,
        open_orders=[OPEN_ORDER],
        open_shifts=[OPEN_SHIFT],
    )


# Inventory -----------------------------------------------------------------------------------

AREA_KITCHEN, AREA_BAR, AREA_STORE = (
    uid("storage:cocina"),
    uid("storage:barra"),
    uid("storage:bodega"),
)
STORAGE_AREAS = [
    inv.StorageArea(
        id=AREA_KITCHEN,
        location_id=LOC,
        name="Refrigerador de cocina",
        kind=inv.StorageAreaKind.kitchen,
        sort_order=1,
        version=1,
    ),
    inv.StorageArea(
        id=AREA_BAR,
        location_id=LOC,
        name="Barra",
        kind=inv.StorageAreaKind.bar,
        sort_order=2,
        version=1,
    ),
    inv.StorageArea(
        id=AREA_STORE,
        location_id=LOC,
        name="Bodega",
        kind=inv.StorageAreaKind.storeroom,
        sort_order=3,
        version=1,
    ),
]

SUP_MEAT, SUP_MARKET, SUP_BEER = uid("sup:carnes"), uid("sup:abastos"), uid("sup:cerveza")
SUPPLIERS = [
    pu.Supplier(
        id=SUP_MEAT,
        name="Carnes Don Chuy",
        kind=pu.SupplierKind.cfdi,
        rfc="CDC010101AAA",
        contact_name="Chuy",
        phone="+523312345678",
        delivery_days=[2, 5],
        version=1,
    ),
    pu.Supplier(
        id=SUP_MARKET,
        name="Mercado de Abastos",
        kind=pu.SupplierKind.market,
        delivery_days=[],
        version=1,
    ),
    pu.Supplier(
        id=SUP_BEER,
        name="Distribuidora de Cerveza",
        kind=pu.SupplierKind.cfdi,
        delivery_days=[3],
        version=1,
    ),
]

# key: (name, unit, category, storage, supplier, cost per base unit, min, max, on hand,
# purchase unit)
_INGREDIENTS: dict[
    str, tuple[str, BaseUnit, str, UUID, UUID | None, str, str, str, str, tuple[str, str] | None]
] = {
    "pastor": (
        "Carne al pastor",
        BaseUnit.g,
        "Carnes",
        AREA_KITCHEN,
        SUP_MEAT,
        "0.095",
        "5000",
        "20000",
        "12400",
        None,
    ),
    "asada": (
        "Carne asada",
        BaseUnit.g,
        "Carnes",
        AREA_KITCHEN,
        SUP_MEAT,
        "0.168",
        "4000",
        "15000",
        "6300",
        None,
    ),
    "tortilla_maiz": (
        "Tortilla de maíz",
        BaseUnit.pza,
        "Tortillas",
        AREA_KITCHEN,
        SUP_MARKET,
        "0.6",
        "200",
        "800",
        "540",
        ("paquete", "50"),
    ),
    "tortilla_harina": (
        "Tortilla de harina",
        BaseUnit.pza,
        "Tortillas",
        AREA_KITCHEN,
        SUP_MARKET,
        "1.5",
        "60",
        "240",
        "96",
        ("paquete", "12"),
    ),
    "queso": (
        "Queso Oaxaca",
        BaseUnit.g,
        "Lácteos",
        AREA_KITCHEN,
        SUP_MARKET,
        "0.16",
        "2000",
        "6000",
        "3100",
        None,
    ),
    "aguacate": (
        "Aguacate",
        BaseUnit.g,
        "Frutas y verduras",
        AREA_KITCHEN,
        SUP_MARKET,
        "0.085",
        "3000",
        "8000",
        "1200",
        None,
    ),
    "pina": (
        "Piña",
        BaseUnit.g,
        "Frutas y verduras",
        AREA_KITCHEN,
        SUP_MARKET,
        "0.028",
        "1500",
        "5000",
        "-300",
        None,
    ),
    "cerveza": (
        "Cerveza (botella)",
        BaseUnit.pza,
        "Bebidas",
        AREA_BAR,
        SUP_BEER,
        "17.5",
        "48",
        "240",
        "131",
        ("caja", "24"),
    ),
    "horchata": (
        "Agua de horchata",
        BaseUnit.ml,
        "Preparados",
        AREA_BAR,
        None,
        "0.012",
        "4000",
        "16000",
        "9500",
        None,
    ),
    "arroz": (
        "Arroz",
        BaseUnit.g,
        "Abarrotes",
        AREA_STORE,
        SUP_MARKET,
        "0.024",
        "2000",
        "10000",
        "7000",
        ("costal", "25000"),
    ),
    "leche": (
        "Leche",
        BaseUnit.ml,
        "Lácteos",
        AREA_STORE,
        SUP_MARKET,
        "0.026",
        "4000",
        "12000",
        "6000",
        ("caja", "12000"),
    ),
    "azucar": (
        "Azúcar",
        BaseUnit.g,
        "Abarrotes",
        AREA_STORE,
        SUP_MARKET,
        "0.03",
        "2000",
        "10000",
        "4500",
        None,
    ),
}


def _ingredient(key: str) -> inv.Ingredient:
    name, unit, category, storage, supplier, cost, low, high, _, pack = _INGREDIENTS[key]
    return inv.Ingredient(
        id=ING[key],
        name=name,
        category=category,
        base_unit=unit,
        purchase_units=[inv.PurchaseUnit(name=pack[0], qty_base=D(pack[1]), is_default=True)]
        if pack
        else [],
        yield_pct=D("92") if key == "aguacate" else D("100"),
        default_supplier_id=supplier,
        is_prepared=key == "horchata",
        current_cost=D(cost),
        levels=[
            inv.StockLevel(
                location_id=LOC, storage_area_id=storage, min_qty=D(low), max_qty=D(high)
            )
        ],
        version=1,
    )


INGREDIENTS = [_ingredient(key) for key in _INGREDIENTS]


def _value(qty: Decimal, cost: Decimal) -> int:
    return int((qty * cost * 100).quantize(D(1)))


def _stock_item(key: str) -> inv.StockItem:
    name, unit, _, storage, _, cost, low, high, on_hand, _ = _INGREDIENTS[key]
    qty = D(on_hand)
    status = (
        inv.StockStatus.negative
        if qty < 0
        else inv.StockStatus.below_min
        if qty < D(low)
        else inv.StockStatus.ok
    )
    return inv.StockItem(
        ingredient_id=ING[key],
        name=name,
        base_unit=unit,
        storage_area_id=storage,
        on_hand=qty,
        unit_cost=D(cost),
        value=_value(qty, D(cost)),
        min_qty=D(low),
        max_qty=D(high),
        status=status,
        last_counted_at=at(8, 0, TODAY - dt.timedelta(days=2)),
    )


STOCK = [_stock_item(key) for key in _INGREDIENTS]


def _recipe_line(key: str, qty: str, unit: str, base: str) -> inv.RecipeLine:
    cost = D(_INGREDIENTS[key][5])
    return inv.RecipeLine(
        id=uid(f"rl:{key}:{qty}{unit}"),
        ingredient_id=ING[key],
        qty=D(qty),
        unit=unit,
        qty_base=D(base),
        cost=_value(D(base), cost),
    )


def _recipe(
    key: str,
    kind: inv.RecipeTargetKind,
    target: UUID,
    name: str,
    yield_qty: str,
    lines: list[inv.RecipeLine],
) -> inv.Recipe:
    total = sum(line.cost or 0 for line in lines)
    return inv.Recipe(
        id=uid(f"recipe:{key}"),
        target_kind=kind,
        target_id=target,
        target_name=name,
        recipe_version=1,
        effective_from=dt.date(2026, 11, 1),
        yield_qty=D(yield_qty),
        status=inv.RecipeStatus.confirmed,
        lines=lines,
        cost_per_yield_unit=(D(total) / 100 / D(yield_qty)).quantize(D("0.000001")),
        version=1,
    )


RECIPES = [
    _recipe(
        "pastor",
        inv.RecipeTargetKind.menu_item,
        item_id("pastor"),
        "Taco al pastor",
        "1",
        [
            _recipe_line("pastor", "60", "g", "60"),
            _recipe_line("tortilla_maiz", "2", "pza", "2"),
            _recipe_line("pina", "15", "g", "15"),
        ],
    ),
    _recipe(
        "asada",
        inv.RecipeTargetKind.menu_item,
        item_id("asada"),
        "Taco de asada",
        "1",
        [_recipe_line("asada", "60", "g", "60"), _recipe_line("tortilla_maiz", "2", "pza", "2")],
    ),
    _recipe(
        "gringa",
        inv.RecipeTargetKind.menu_item,
        item_id("gringa"),
        "Gringa",
        "1",
        [
            _recipe_line("pastor", "100", "g", "100"),
            _recipe_line("tortilla_harina", "2", "pza", "2"),
            _recipe_line("queso", "50", "g", "50"),
            _recipe_line("pina", "20", "g", "20"),
        ],
    ),
    _recipe(
        "cerveza",
        inv.RecipeTargetKind.menu_item,
        item_id("cerveza"),
        "Cerveza",
        "1",
        [_recipe_line("cerveza", "1", "pza", "1")],
    ),
    _recipe(
        "horchata_vaso",
        inv.RecipeTargetKind.menu_item,
        item_id("horchata"),
        "Agua de horchata",
        "1",
        [_recipe_line("horchata", "350", "ml", "350")],
    ),
    _recipe(
        "horchata",
        inv.RecipeTargetKind.ingredient,
        ING["horchata"],
        "Agua de horchata",
        "4000",
        [
            _recipe_line("arroz", "0.4", "kg", "400"),
            _recipe_line("leche", "1", "l", "1000"),
            _recipe_line("azucar", "0.3", "kg", "300"),
        ],
    ),
]

MOVEMENTS = [
    inv.StockMovement(
        id=uid("mov:1"),
        location_id=LOC,
        ingredient_id=ING["asada"],
        kind=inv.MovementKind.purchase,
        qty_delta=D("10000"),
        unit_cost=D("0.168"),
        value=168000,
        occurred_at=at(9, 15),
        business_date=TODAY,
        source=inv.MovementSource.purchase,
        source_id=uid("purchase:1"),
        created_by=MARISOL,
    ),
    inv.StockMovement(
        id=uid("mov:2"),
        location_id=LOC,
        ingredient_id=ING["asada"],
        kind=inv.MovementKind.sale,
        qty_delta=D("-600"),
        unit_cost=D("0.168"),
        value=-10080,
        occurred_at=at(12, 7),
        business_date=TODAY,
        source=inv.MovementSource.order_line,
        source_id=uid("line:closed:2"),
    ),
    inv.StockMovement(
        id=uid("mov:3"),
        location_id=LOC,
        ingredient_id=ING["cerveza"],
        kind=inv.MovementKind.waste,
        qty_delta=D("-1"),
        unit_cost=D("17.5"),
        value=-1750,
        occurred_at=at(13, 55),
        business_date=TODAY,
        source=inv.MovementSource.waste,
        source_id=uid("waste:void"),
        note="Línea anulada ya preparada",
    ),
]

WASTE = [
    inv.WasteEntry(
        id=uid("waste:void"),
        location_id=LOC,
        subject_kind=inv.WasteSubjectKind.menu_item,
        subject_id=item_id("cerveza"),
        subject_name="Cerveza",
        qty=D("1"),
        unit="pza",
        reason_code="returned",
        value=1750,
        occurred_at=at(13, 55),
        business_date=TODAY,
        created_by=None,
        source=inv.WasteSource.void,
    ),
    inv.WasteEntry(
        id=uid("waste:aguacate"),
        location_id=LOC,
        subject_kind=inv.WasteSubjectKind.ingredient,
        subject_id=ING["aguacate"],
        subject_name="Aguacate",
        qty=D("0.5"),
        unit="kg",
        reason_code="expired",
        note="Se pasó de maduro",
        value=4250,
        occurred_at=at(10, 20),
        business_date=TODAY,
        created_by=CHUY,
        source=inv.WasteSource.erp,
    ),
]

PRODUCTION = inv.ProductionBatch(
    id=uid("prod:horchata"),
    location_id=LOC,
    recipe_id=uid("recipe:horchata"),
    ingredient_id=ING["horchata"],
    produced_qty=D("3800"),
    expected_qty=D("4000"),
    unit_cost=D("0.011711"),
    produced_at=at(10, 0),
    created_by=CHUY,
    consumed=[
        inv.StockMovement(
            id=uid("mov:p1"),
            location_id=LOC,
            ingredient_id=ING["arroz"],
            kind=inv.MovementKind.production_out,
            qty_delta=D("-400"),
            unit_cost=D("0.024"),
            value=-960,
            occurred_at=at(10, 0),
            business_date=TODAY,
            source=inv.MovementSource.production,
            source_id=uid("prod:horchata"),
            created_by=CHUY,
        ),
        inv.StockMovement(
            id=uid("mov:p2"),
            location_id=LOC,
            ingredient_id=ING["leche"],
            kind=inv.MovementKind.production_out,
            qty_delta=D("-1000"),
            unit_cost=D("0.026"),
            value=-2600,
            occurred_at=at(10, 0),
            business_date=TODAY,
            source=inv.MovementSource.production,
            source_id=uid("prod:horchata"),
            created_by=CHUY,
        ),
        inv.StockMovement(
            id=uid("mov:p3"),
            location_id=LOC,
            ingredient_id=ING["azucar"],
            kind=inv.MovementKind.production_out,
            qty_delta=D("-300"),
            unit_cost=D("0.03"),
            value=-900,
            occurred_at=at(10, 0),
            business_date=TODAY,
            source=inv.MovementSource.production,
            source_id=uid("prod:horchata"),
            created_by=CHUY,
        ),
    ],
)

# A closed count of the kitchen fridge with a planted shortage: 2 kg of carne asada are missing.
_COUNTED = {
    "pastor": "12400",
    "asada": "4300",
    "tortilla_maiz": "536",
    "tortilla_harina": "96",
    "queso": "3050",
    "aguacate": "1200",
    "pina": "0",
}
COUNT_ID = uid("count:1")


def count() -> inv.Count:
    lines = [
        inv.CountLine(
            ingredient_id=ING[key],
            name=_INGREDIENTS[key][0],
            base_unit=_INGREDIENTS[key][1],
            storage_area_id=AREA_KITCHEN,
            counted_qty=D(qty),
            entries=[inv.QtyInUnit(qty=D(qty), unit=_INGREDIENTS[key][1].value)],
            counted_by=CHUY,
            counted_at=at(8, 20),
        )
        for key, qty in _COUNTED.items()
    ]
    return inv.Count(
        id=COUNT_ID,
        location_id=LOC,
        storage_area_ids=[AREA_KITCHEN],
        status=inv.CountStatus.closed,
        started_at=at(8, 0),
        started_by=CHUY,
        closed_at=at(8, 40),
        closed_by=MARISOL,
        progress=inv.CountProgress(total=len(lines), counted=len(lines)),
        lines=lines,
        version=3,
    )


def variance() -> inv.Variance:
    tolerance = SETTINGS.variance_tolerance_pct
    lines = []
    for key, counted in _COUNTED.items():
        name, unit, _, _, _, cost, _, _, expected, _ = _INGREDIENTS[key]
        diff = D(counted) - D(expected)
        over = D(expected) != 0 and abs(diff) / abs(D(expected)) * 100 > tolerance
        lines.append(
            inv.VarianceLine(
                ingredient_id=ING[key],
                name=name,
                base_unit=unit,
                storage_area_id=AREA_KITCHEN,
                expected_qty=D(expected),
                counted_qty=D(counted),
                difference_qty=diff,
                unit_cost=D(cost),
                difference_value=_value(diff, D(cost)),
                tolerance_pct=tolerance,
                over_tolerance=bool(over),
                waste_qty=D("500") if key == "aguacate" else D("0"),
            )
        )
    lines.sort(key=lambda line: line.difference_value or 0)
    total = sum(line.difference_value or 0 for line in lines)
    over_total = sum(line.difference_value or 0 for line in lines if line.over_tolerance)
    expected_value = sum(_value(line.expected_qty, line.unit_cost or D(0)) for line in lines)
    return inv.Variance(
        count_id=COUNT_ID,
        location_id=LOC,
        closed_at=at(8, 40),
        expected_value=expected_value,
        counted_value=expected_value + total,
        difference_value=total,
        over_tolerance_value=over_total,
        by_area=[
            inv.VarianceGroup(
                storage_area_id=AREA_KITCHEN,
                name="Refrigerador de cocina",
                difference_value=total,
                over_tolerance_value=over_total,
            )
        ],
        lines=lines,
    )


# Purchasing ----------------------------------------------------------------------------------

PURCHASES = [
    pu.Purchase(
        id=uid("purchase:1"),
        location_id=LOC,
        supplier_id=SUP_MEAT,
        supplier_name="Carnes Don Chuy",
        status=pu.PurchaseStatus.confirmed,
        capture=pu.CaptureMethod.manual,
        document_date=TODAY,
        received_at=at(9, 15),
        subtotal=168000,
        tax=0,
        total=168000,
        created_by=MARISOL,
        confirmed_by=MARISOL,
        confirmed_at=at(9, 15),
        version=2,
        lines=[
            pu.PurchaseLine(
                id=uid("pl:1"),
                description="Arrachera para asar",
                ingredient_id=ING["asada"],
                match=pu.LineMatch.matched,
                qty=D("10"),
                unit="kg",
                unit_price=D("168"),
                line_total=168000,
                qty_base=D("10000"),
                price_change_pct=D("20"),
            )
        ],
    ),
    pu.Purchase(
        id=uid("purchase:2"),
        location_id=LOC,
        supplier_id=SUP_BEER,
        supplier_name="Distribuidora de Cerveza",
        status=pu.PurchaseStatus.draft,
        capture=pu.CaptureMethod.cfdi,
        document_date=TODAY,
        cfdi_uuid=uid("cfdi:1"),
        file_id=uid("file:cfdi"),
        subtotal=432000,
        tax=69120,
        total=501120,
        created_by=MARISOL,
        version=1,
        lines=[
            pu.PurchaseLine(
                id=uid("pl:2"),
                description="CERVEZA CLARA 355ML C/24",
                ingredient_id=ING["cerveza"],
                match=pu.LineMatch.matched,
                qty=D("10"),
                unit="caja",
                unit_price=D("420"),
                line_total=420000,
                qty_base=D("240"),
                price_change_pct=D("0"),
            ),
            pu.PurchaseLine(
                id=uid("pl:3"),
                description="HIELO BOLSA 5KG",
                match=pu.LineMatch.unmatched,
                qty=D("4"),
                unit="pza",
                unit_price=D("30"),
                line_total=12000,
            ),
        ],
    ),
]


def purchase_summary(purchase: pu.Purchase) -> pu.PurchaseSummary:
    return pu.PurchaseSummary(
        id=purchase.id,
        location_id=purchase.location_id,
        supplier_name=purchase.supplier_name,
        status=purchase.status,
        capture=purchase.capture,
        document_date=purchase.document_date,
        total=purchase.total,
        unmatched_lines=sum(1 for line in purchase.lines if line.match is not pu.LineMatch.matched),
    )


def reorder() -> pu.ReorderSuggestions:
    lines = []
    for key in ("aguacate", "pina"):
        name, _, _, _, _, cost, low, high, on_hand, _ = _INGREDIENTS[key]
        need = D(high) - D(on_hand)
        lines.append(
            pu.ReorderLine(
                ingredient_id=ING[key],
                name=name,
                on_hand=D(on_hand),
                min_qty=D(low),
                max_qty=D(high),
                suggested_qty=need,
                last_unit_price=D(cost),
                estimated_cost=_value(need, D(cost)),
            )
        )
    return pu.ReorderSuggestions(
        location_id=LOC,
        generated_at=at(14, 0),
        groups=[
            pu.ReorderGroup(
                supplier_id=SUP_MARKET,
                supplier_name="Mercado de Abastos",
                lines=lines,
                estimated_total=sum(line.estimated_cost or 0 for line in lines),
                share_text_es=(
                    "Pedido Taquería El Güero (Centro):\n- Aguacate: 6.8 kg\n- Piña: 5.3 kg"
                ),
            )
        ],
    )


CAPTURE_USAGE = pu.CaptureUsage(period="2026-12", used=3, cap=30)

# Costing -------------------------------------------------------------------------------------


def _net(price: int) -> int:
    return int((D(price) / D("1.16")).quantize(D(1), rounding="ROUND_HALF_UP"))


def dish_cost(item: c.MenuItem) -> f.DishCost:
    recipe = next((r for r in RECIPES if r.target_id == item.id), None)
    target = SETTINGS.target_food_cost_pct
    net = _net(item.price)
    if recipe is None:
        return f.DishCost(
            menu_item_id=item.id,
            name=item.name,
            category_id=item.category_id,
            price=item.price,
            price_net=net,
            target_food_cost_pct=target,
            over_target=False,
            confidence=f.CostConfidence.missing,
        )
    cost = sum(line.cost or 0 for line in recipe.lines)
    pct = (D(cost) / D(net) * 100).quantize(D("0.1"))
    fee = int((D(item.price) * SETTINGS.card_fee_pct / 100).quantize(D(1)))
    suggested = (
        int((D(cost) / (target / 100) * D("1.16") / 100).quantize(D(1), rounding="ROUND_UP")) * 100
    )
    return f.DishCost(
        menu_item_id=item.id,
        name=item.name,
        category_id=item.category_id,
        price=item.price,
        price_net=net,
        cost=cost,
        food_cost_pct=pct,
        margin=net - cost,
        margin_after_card_fee=net - cost - fee,
        target_food_cost_pct=target,
        over_target=pct > target,
        suggested_price=suggested if pct > target else None,
        confidence=f.CostConfidence.confirmed,
    )


def dish_cost_detail(item: c.MenuItem) -> f.DishCostDetail:
    base = dish_cost(item)
    recipe = next((r for r in RECIPES if r.target_id == item.id), None)
    components = []
    for line in recipe.lines if recipe else []:
        key = next(k for k, v in ING.items() if v == line.ingredient_id)
        components.append(
            f.CostComponent(
                ingredient_id=line.ingredient_id,
                name=_INGREDIENTS[key][0],
                qty_base=line.qty_base,
                base_unit=_INGREDIENTS[key][1],
                unit_cost=D(_INGREDIENTS[key][5]),
                cost=line.cost,
                share_pct=(D(line.cost or 0) / D(base.cost) * 100).quantize(D("0.1"))
                if base.cost
                else None,
                price_changed_on=TODAY if key == "asada" else None,
                is_prepared=key == "horchata",
            )
        )
    return f.DishCostDetail(
        **base.model_dump(),
        recipe_id=recipe.id if recipe else None,
        as_of=TODAY,
        components=components,
    )


PRICE_HISTORY = [
    f.IngredientPricePoint(
        effective_from=dt.date(2026, 11, 3),
        unit_price=D("0.14"),
        source=f.PriceSource.cfdi,
        supplier_id=SUP_MEAT,
        supplier_name="Carnes Don Chuy",
    ),
    f.IngredientPricePoint(
        effective_from=TODAY,
        unit_price=D("0.168"),
        source=f.PriceSource.purchase,
        supplier_id=SUP_MEAT,
        supplier_name="Carnes Don Chuy",
        purchase_id=uid("purchase:1"),
        change_pct=D("20"),
    ),
]

# Finance -------------------------------------------------------------------------------------

EXP_RENT, EXP_UTIL, EXP_MAINT, EXP_SUPPLIES = (
    uid(f"expcat:{k}") for k in ("renta", "servicios", "mantenimiento", "insumos")
)
EXPENSE_CATEGORIES = [
    f.ExpenseCategory(id=EXP_RENT, name="Renta", kind=f.ExpenseKind.fixed, version=1),
    f.ExpenseCategory(id=EXP_UTIL, name="Luz, agua y gas", kind=f.ExpenseKind.fixed, version=1),
    f.ExpenseCategory(id=EXP_MAINT, name="Mantenimiento", kind=f.ExpenseKind.variable, version=1),
    f.ExpenseCategory(
        id=EXP_SUPPLIES, name="Insumos varios", kind=f.ExpenseKind.variable, version=1
    ),
]
EXPENSES = [
    f.Expense(
        id=uid("exp:hielo"),
        location_id=LOC,
        category_id=EXP_SUPPLIES,
        amount=35000,
        business_date=TODAY,
        payment_method=p.PaymentMethod.cash,
        description="Hielo",
        cash_movement_id=uid("cash:1"),
        created_by=BETO,
        created_at=at(12, 30),
        version=1,
    ),
    f.Expense(
        id=uid("exp:plomero"),
        location_id=LOC,
        category_id=EXP_MAINT,
        amount=120000,
        business_date=TODAY - dt.timedelta(days=1),
        payment_method=p.PaymentMethod.transfer,
        description="Plomero: fuga en la tarja",
        created_by=MARISOL,
        created_at=at(17, 0, TODAY - dt.timedelta(days=1)),
        version=1,
    ),
]
RECURRING = [
    f.RecurringExpense(
        id=uid("rec:renta"),
        location_id=LOC,
        category_id=EXP_RENT,
        name="Renta del local",
        amount=3000000,
        period=f.RecurringPeriod.monthly,
        proration=f.Proration.open_days,
        starts_on=dt.date(2026, 1, 1),
        version=1,
    ),
    f.RecurringExpense(
        id=uid("rec:luz"),
        location_id=LOC,
        category_id=EXP_UTIL,
        name="Luz",
        amount=650000,
        period=f.RecurringPeriod.monthly,
        proration=f.Proration.open_days,
        starts_on=dt.date(2026, 1, 1),
        version=1,
    ),
]
PAYROLL = [
    f.PayrollEntry(
        id=uid("payroll:w48"),
        location_id=LOC,
        period_start=dt.date(2026, 11, 23),
        period_end=dt.date(2026, 11, 29),
        amount=2850000,
        version=1,
    ),
]

WEEK_START, WEEK_END = dt.date(2026, 11, 23), dt.date(2026, 11, 29)
QUALITY = f.StatementQuality(
    cogs_basis=f.CogsBasis.theoretical,
    sales_without_recipe_pct=D("12.4"),
    missing_es=["2 platillos vendidos no tienen receta: Quesadilla, Flan napolitano."],
)


def _statement_lines(
    net_sales: int,
    cogs: int,
    rent: int,
    utilities: int,
    maintenance: int,
    payroll: int,
    card_fees: int,
    tips: int,
    discounts: int,
    waste: int,
) -> f.StatementLines:
    expenses = rent + utilities + maintenance
    gross = net_sales - cogs
    profit = gross - expenses - payroll - card_fees
    return f.StatementLines(
        net_sales=net_sales,
        cost_of_goods=cogs,
        gross_profit=gross,
        expenses_by_category=[
            f.CategoryAmount(category_id=EXP_RENT, name="Renta", amount=rent),
            f.CategoryAmount(category_id=EXP_UTIL, name="Luz, agua y gas", amount=utilities),
            f.CategoryAmount(category_id=EXP_MAINT, name="Mantenimiento", amount=maintenance),
        ],
        expenses=expenses,
        payroll=payroll,
        card_fees=card_fees,
        net_profit=profit,
        net_margin_pct=(D(profit) / D(net_sales) * 100).quantize(D("0.1")) if net_sales else None,
        tips=tips,
        discounts=discounts,
        waste_value=waste,
    )


def income_statement(granularity: f.Granularity = f.Granularity.total) -> f.IncomeStatement:
    total = f.StatementPeriod(
        start=WEEK_START,
        end=WEEK_END,
        quality=QUALITY,
        lines=_statement_lines(
            18450000, 6280000, 692300, 150000, 120000, 2850000, 310000, 1620000, 215000, 86000
        ),
    )
    return f.IncomeStatement(
        location_id=LOC,
        start=WEEK_START,
        end=WEEK_END,
        granularity=granularity,
        periods=[total],
        total=total,
    )


def dashboard() -> f.Dashboard:
    lines = income_statement().total.lines
    perf = [
        f.ItemPerformance(
            menu_item_id=item_id("pastor"),
            name="Taco al pastor",
            units=D("1840"),
            net_sales=4441400,
            margin=3098600,
            food_cost_pct=D("30.2"),
        ),
        f.ItemPerformance(
            menu_item_id=item_id("gringa"),
            name="Gringa",
            units=D("410"),
            net_sales=2297400,
            margin=1433900,
            food_cost_pct=D("37.6"),
        ),
        f.ItemPerformance(
            menu_item_id=item_id("cerveza"),
            name="Cerveza",
            units=D("620"),
            net_sales=2939700,
            margin=1854700,
            food_cost_pct=D("36.9"),
        ),
    ]
    return f.Dashboard(
        location_id=LOC,
        start=WEEK_START,
        end=WEEK_END,
        net_sales=f.Metric(value=lines.net_sales, previous=17120000, change_pct=D("7.8")),
        cost_of_goods=f.Metric(value=lines.cost_of_goods, previous=5650000, change_pct=D("11.2")),
        gross_margin_pct=f.PctMetric(value=D("66"), previous=D("67")),
        net_profit=f.Metric(
            value=lines.net_profit,
            previous=7900000,
            change_pct=((D(lines.net_profit) / D(7900000) - 1) * 100).quantize(D("0.1")),
        ),
        tickets=f.CountMetric(value=1312, previous=1240),
        average_ticket=f.Metric(value=14062, previous=13806, change_pct=D("1.9")),
        top_items=perf,
        bottom_items=[
            f.ItemPerformance(
                menu_item_id=item_id("flan"), name="Flan napolitano", units=D("22"), net_sales=91000
            )
        ],
        open_alerts=2,
        detected_losses=f.DetectedLosses(
            variance_over_tolerance=33600,
            waste=86000,
            price_increases_caught=39600,
            total=33600 + 86000 + 39600,
            has_count=True,
        ),
        quality=QUALITY,
    )


def sales_report(group_by: f.SalesGroupBy) -> f.SalesReport:
    rows = [
        f.SalesRow(
            key=str(item_id("pastor")),
            label="Taco al pastor",
            units=D("1840"),
            net_sales=5152000,
            discounts=60000,
            voids_count=6,
            voids_amount=16800,
        ),
        f.SalesRow(
            key=str(item_id("cerveza")),
            label="Cerveza",
            units=D("620"),
            net_sales=3410000,
            discounts=0,
            voids_count=3,
            voids_amount=16500,
        ),
    ]
    return f.SalesReport(
        location_id=LOC,
        start=WEEK_START,
        end=WEEK_END,
        group_by=group_by,
        rows=rows,
        total=f.SalesRow(
            key="total",
            label="Total",
            units=D("2460"),
            tickets=1312,
            net_sales=8562000,
            discounts=60000,
            voids_count=9,
            voids_amount=33300,
            tips=1620000,
        ),
    )


ALERTS = [
    f.Alert(
        id=uid("alert:asada"),
        location_id=LOC,
        kind=f.AlertKind.price_increase,
        severity=f.AlertSeverity.urgent,
        status=f.AlertStatus.open,
        title_es="La carne asada subió 20 %",
        body_es="Pasó de $140 a $168 por kg con Carnes Don Chuy. Afecta al Taco de asada: "
        "su costo sube de 31.8 % a 37.4 % del precio.",
        subject_kind=f.AlertSubjectKind.ingredient,
        subject_id=ING["asada"],
        data={
            "old_unit_price": "0.14",
            "new_unit_price": "0.168",
            "change_pct": "20",
            "affected_menu_item_ids": [str(item_id("asada"))],
        },
        first_seen_at=at(9, 16),
        last_seen_at=at(9, 16),
    ),
    f.Alert(
        id=uid("alert:aguacate"),
        location_id=LOC,
        kind=f.AlertKind.low_stock,
        severity=f.AlertSeverity.warning,
        status=f.AlertStatus.open,
        title_es="Queda poco aguacate",
        body_es="Hay 1.2 kg y el mínimo es 3 kg. Sugerencia: pedir 6.8 kg al Mercado de Abastos.",
        subject_kind=f.AlertSubjectKind.ingredient,
        subject_id=ING["aguacate"],
        data={"on_hand": "1200", "min_qty": "3000", "suggested_qty": "6800"},
        first_seen_at=at(10, 21),
        last_seen_at=at(13, 0),
    ),
]

FILE = f.StoredFile(
    id=uid("file:cfdi"),
    purpose=f.FilePurpose.purchase_cfdi,
    mime="application/xml",
    size_bytes=4821,
    sha256="0" * 64,
    url=None,
    created_at=at(9, 30),
)
