"""The demo restaurant: 'Taquería El Güero', Centro, one ordinary Tuesday.

The restaurant itself lives in `mermia_fixtures` (`restaurant.py` for the menu, ingredients,
suppliers and recipes the seed has always had, `tamal.py` for the floor, staff, stock, the
cash shift and its orders), so the mock and `supabase db reset` show the same restaurant
(TM-124). This module only turns those rows into contract models: an example that breaks the
contract fails at import. Order amounts come from `tamal_contracts.money`, never typed by hand.
Ids are stable, so a client can hard-code them in a test.

Demo PINs (mock and local seed only): Marisol 1111 (manager), Beto 2222 (cashier), Ana 3333
(waiter), Chuy 4444 (kitchen).
"""

import datetime as dt
from collections.abc import Callable, Iterable
from decimal import ROUND_HALF_UP, ROUND_UP, Decimal
from uuid import UUID, uuid5

from pydantic import JsonValue

from mermia_fixtures import restaurant as r
from mermia_fixtures import tamal as t
from mermia_fixtures.build import base_unit_price, salsa_cost_per_g
from tamal_contracts import catalog as c
from tamal_contracts import finance as f
from tamal_contracts import identity as i
from tamal_contracts import inventory as inv
from tamal_contracts import pos as p
from tamal_contracts import purchasing as pu
from tamal_contracts.common import BaseUnit
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import Role, permissions_of, pin_session_permissions
from tamal_contracts.sync import PosSettings, PosSnapshot

TZ = t.TZ
TODAY = t.DAY
D = Decimal
at = t.at


def uid(name: str) -> UUID:
    """An id of the mock's own: the same namespace as `tamal.pos_id`."""
    return uuid5(t.POS_NAMESPACE, name)


def _u(value: str) -> UUID:
    return UUID(value)


TENANT = i.TenantRef(id=_u(t.tenant_id()), name=r.TENANT_NAME)
LOC = _u(t.location_id())
DEVICE, DEVICE_2 = (uid(f"device:{d.key}") for d in t.DEVICES)
OWNER_USER = i.UserRef(id=_u(t.app_user_id(t.OWNER)), name="Rodrigo", email="dueno@example.com")
MANAGER_USER = i.UserRef(id=_u(t.app_user_id(t.MANAGER_USER)), name="Lupita")

# Settings ------------------------------------------------------------------------------------


def _reasons(pairs: tuple[tuple[str, str], ...]) -> list[i.ReasonOption]:
    return [i.ReasonOption(code=code, label_es=label) for code, label in pairs]


SETTINGS = i.TenantSettings(
    default_tax_rate=t.TAX_RATE,
    target_food_cost_pct=t.TARGET_FOOD_COST_PCT,
    card_fee_pct=t.CARD_FEE_PCT,
    tip_presets_pct=list(t.TIP_PRESETS_PCT),
    variance_tolerance_pct=t.VARIANCE_TOLERANCE_PCT,
    void_reasons=_reasons(t.VOID_REASONS),
    discount_reasons=_reasons(t.DISCOUNT_REASONS),
    cash_movement_reasons=_reasons(t.CASH_MOVEMENT_REASONS),
    waste_reasons=_reasons(t.WASTE_REASONS),
    version=1,
)

_CENTRO = next(lo for lo in r.LOCATIONS if lo.key == t.LOCATION)
LOCATION = i.Location(
    id=LOC,
    name=_CENTRO.name,
    timezone=r.TIMEZONE,
    address=_CENTRO.address,
    business_day_cutoff=t.BUSINESS_DAY_CUTOFF,
    closed_weekdays=list(t.CLOSED_WEEKDAYS),
    receipt=i.ReceiptHeader(
        trade_name=t.RECEIPT.trade_name,
        legal_name=t.RECEIPT.legal_name,
        rfc=t.RECEIPT.rfc,
        tax_regime=t.RECEIPT.tax_regime,
        place_of_issue=t.RECEIPT.place_of_issue,
        address=t.RECEIPT.address,
        footer=t.RECEIPT.footer,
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
    min_app_version=t.APP_VERSION,
)

# People and devices --------------------------------------------------------------------------

STAFF_KEYS = {person.key: _u(t.staff_id(person.key)) for person in t.STAFF}
MARISOL, BETO, ANA, CHUY = (STAFF_KEYS[k] for k in ("marisol", "beto", "ana", "chuy"))
PINS = {STAFF_KEYS[person.key]: person.pin for person in t.STAFF}

STAFF = [
    i.Staff(
        id=STAFF_KEYS[person.key],
        display_name=person.name,
        role=Role(person.role),
        location_ids=[LOC],
        is_active=True,
        has_pin=True,
        version=1,
        editable=True,
    )
    for person in t.STAFF
]
POS_STAFF = [
    i.PosStaff(
        id=STAFF_KEYS[person.key],
        display_name=person.name,
        role=Role(person.role),
        permissions=pin_session_permissions(Role(person.role)),  # in by PIN (#648)
        is_active=True,
        # A verifier is made for one device, with its key: `devices.pos_staff` fills it in.
        pin=None,
    )
    for person in t.STAFF
]

DEVICES = [
    i.Device(
        id=uid(f"device:{d.key}"),
        name=d.name,
        location_id=LOC,
        platform=i.DevicePlatform(d.platform),
        app_version=t.APP_VERSION,
        folio_prefix=d.folio_prefix,
        paired_at=t.DEVICE_PAIRED_AT,
        paired_by=_u(t.app_user_id(t.DEVICE_PAIRED_BY)),
        last_seen_at=d.last_seen,
    )
    for d in t.DEVICES
]


def me(role: Role = Role.owner) -> i.Me:
    staff_id = next((s.id for s in STAFF if s.role is role), None)
    user = {Role.owner: OWNER_USER, Role.manager: MANAGER_USER}.get(role) or i.UserRef(
        id=uid(f"user:{role}"), name=role.title()
    )
    return i.Me(
        user=user,
        tenant=TENANT,
        role=role,
        permissions=permissions_of(role),
        all_locations=role in (Role.owner, Role.admin),
        locations=[i.LocationRef(id=LOC, name=LOCATION.name)],
        staff_id=staff_id,
    )


# Floor and stations --------------------------------------------------------------------------

STATION = {s.key: uid(f"station:{s.key}") for s in t.STATIONS}
KITCHEN, BAR = STATION["cocina"], STATION["barra"]
STATIONS = [
    c.Station(
        id=STATION[s.key], location_id=LOC, name=s.name, kind=c.StationKind(s.kind), version=1
    )
    for s in t.STATIONS
]

AREAS = [
    c.Area(
        id=uid(f"area:{a.key}"), location_id=LOC, name=a.name, sort_order=a.sort_order, version=1
    )
    for a in t.AREAS
]
TABLES = [
    c.Table(
        id=uid(table.key),
        area_id=uid(f"area:{a.key}"),
        label=table.label,
        seats=table.seats,
        sort_order=table.sort_order,
        version=1,
    )
    for a in t.AREAS
    for table in a.tables
]

# Menu ----------------------------------------------------------------------------------------

CATEGORY = {name: _u(t.menu_category_id(name)) for name in t.CATEGORIES}
CAT_TACOS, CAT_DRINKS, CAT_DESSERTS = CATEGORY["Tacos"], CATEGORY["Bebidas"], CATEGORY["Postres"]
# #1236: the food-cost target per category (percent points); a category not here uses the
# restaurant's. One dish carries its own, as an exception.
CATEGORY_TARGET = {
    "Bebidas": D("20"),
    "Tacos": D("30"),
    "Especialidades": D("38"),
    "Postres": D("25"),
}
DISH_TARGET = {"P023": D("40")}  # Alambre de res
CATEGORIES = [
    c.MenuCategory(
        id=CATEGORY[name],
        name=name,
        sort_order=n,
        target_food_cost_pct=CATEGORY_TARGET.get(name),
        version=1,
    )
    for n, name in enumerate(t.CATEGORIES, 1)
]

# Every ingredient of the restaurant, the salsa verde (a prepared one) included.
ING = {key: _u(t.ingredient_id(key)) for key in [*t.INGREDIENTS, r.SALSA_VERDE]}
ING_KEY = {v: k for k, v in ING.items()}

GROUP = {g.key: uid(f"mod:{g.key}") for g in t.MODIFIER_GROUPS}
OPTION = {(g.key, o.key): uid(f"opt:{o.key}") for g in t.MODIFIER_GROUPS for o in g.options}
G_TORTILLA, G_EXTRAS, G_SIZE = GROUP["tortilla"], GROUP["extras"], GROUP["tamano"]
O_MAIZ, O_HARINA = OPTION[("tortilla", "maiz")], OPTION[("tortilla", "harina")]
O_QUESO, O_AGUACATE = OPTION[("extras", "queso")], OPTION[("extras", "aguacate")]
O_CHICA, O_GRANDE = OPTION[("tamano", "chica")], OPTION[("tamano", "grande")]
MODIFIER_GROUPS = [
    c.ModifierGroup(
        id=GROUP[g.key],
        name=g.name,
        min_select=g.min_select,
        max_select=g.max_select,
        version=1,
        options=[
            c.ModifierOption(
                id=OPTION[(g.key, o.key)],
                name=o.name,
                price_delta=o.price_delta,
                sort_order=n,
                ingredient_effects=[
                    c.IngredientEffect(ingredient_id=ING[e.ingredient], qty_delta=e.qty_delta)
                    for e in o.effects
                ],
            )
            for n, o in enumerate(g.options, 1)
        ],
    )
    for g in t.MODIFIER_GROUPS
]


def item_id(code: str) -> UUID:
    """A menu item by its code in the fixture ('P001' is the order of tacos al pastor)."""
    return _u(t.menu_item_id(code))


MENU_ITEMS = [
    c.MenuItem(
        id=item_id(m.code),
        name=m.name,
        short_name=t.SHORT_NAMES.get(m.code),
        category_id=CATEGORY[m.category],
        kind=c.MenuItemKind(m.kind),
        price=t.menu_price(m.code),
        tax_rate=t.TAX_RATE,
        station_id=STATION[t.station_of(m.code)],
        modifier_group_ids=[GROUP[g] for g in t.groups_of(m.code)],
        sort_order=[x.code for x in t.POS_MENU if x.category == m.category].index(m.code) + 1,
        has_recipe=bool(m.recipe),
        target_food_cost_pct=DISH_TARGET.get(m.code),
        version=1,
    )
    for m in t.POS_MENU
]
ITEM = {m.id: m for m in MENU_ITEMS}
_CODE = {item_id(m.code): m.code for m in t.POS_MENU}

# Orders --------------------------------------------------------------------------------------

SHIFT = uid("shift:beto")
_ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
_NO_AMOUNTS = p.LineAmounts(gross=0, discount=0, net=0, tax=0)


def _check_id(order: t.Order, seq: int) -> UUID:
    return uid(f"check:{order.key}:{seq}")


def _line(order: t.Order, line: t.Line) -> p.OrderLine:
    item = ITEM[item_id(line.code)]
    void = line.void
    return p.OrderLine(
        id=uid(f"line:{line.key}"),
        menu_item_id=item.id,
        name=item.name,
        short_name=item.short_name,
        qty=line.qty,
        price=item.price,
        tax_rate=item.tax_rate,
        check_id=_check_id(order, line.check),
        station_id=item.station_id,
        note=line.note,
        modifiers=[
            p.LineModifier(
                group_id=GROUP[m.group],
                option_id=OPTION[(m.group, m.option)],
                name=t.option_of(m.group, m.option).name,
                price_delta=t.option_of(m.group, m.option).price_delta,
            )
            for m in line.mods
        ],
        created_at=at(order.hour, line.minute),
        created_by=ANA,
        device_id=DEVICE_2,
        sent_at=at(order.hour, line.minute + 1) if line.sent else None,
        void=p.LineVoid(
            at=void.when,
            by=STAFF_KEYS[void.by],
            authorized_by=STAFF_KEYS[void.authorized_by],
            reason_code=void.reason,
            was_prepared=void.was_prepared,
        )
        if void
        else None,
        amounts=_NO_AMOUNTS,
    )


def _event(
    order: t.Order,
    name: str,
    kind: p.OrderEventKind,
    when: dt.datetime,
    by: UUID,
    data: dict[str, JsonValue] | None = None,
) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(f"event:{order.key}:{name}"),
        kind=kind,
        at=when,
        by=by,
        device_id=DEVICE_2,
        data=data or {},
    )


def _events(order: t.Order, lines: list[p.OrderLine]) -> list[p.OrderEvent]:
    events = [_event(order, "opened", p.OrderEventKind.opened, order.opened_at, ANA)]
    sent = [line.sent_at for line in lines if line.sent_at is not None]
    if sent and order.status == "open":
        events.append(_event(order, "sent", p.OrderEventKind.sent, min(sent), ANA))
    if order.split_at:
        events.append(
            _event(
                order,
                "split",
                p.OrderEventKind.split_changed,
                order.split_at,
                BETO,
                data={"mode": "equal", "parts": order.checks},
            )
        )
    if order.closed_at:
        events.append(_event(order, "closed", p.OrderEventKind.closed, order.closed_at, BETO))
    return events


def _order(order: t.Order) -> p.Order:
    lines = [_line(order, line) for line in order.lines]
    split = order.checks > 1
    draft = p.Order(
        id=uid(f"order:{order.key}"),
        location_id=LOC,
        business_date=TODAY,
        folio=order.folio,
        channel=p.OrderChannel.dine_in,
        table_id=uid(f"table:{order.table}"),
        table_label=order.table,
        guests=order.guests,
        status=p.OrderStatus(order.status),
        split_mode=p.SplitMode.equal if split else p.SplitMode.none,
        opened_at=order.opened_at,
        opened_by=ANA,
        assigned_to=ANA,
        device_id=DEVICE_2,
        closed_at=order.closed_at,
        updated_at=order.updated_at,
        # each fact that changed after the order was opened has its own clock
        changed_at=p.OrderChangedAt(split=order.split_at, discount=order.discount_at)
        if order.split_at or order.discount_at
        else p.OrderChangedAt(),
        discount=p.Discount(
            kind=p.DiscountKind.percent,
            percent=order.discount_pct,
            reason_code="promo",
            at=order.discount_at,
            by=BETO,
            authorized_by=MARISOL,
        )
        if order.discount_pct is not None and order.discount_at is not None
        else None,
        checks=[
            p.Check(
                id=_check_id(order, n),
                seq=n,
                status=p.CheckStatus.paid if order.status == "closed" else p.CheckStatus.open,
                totals=_ZERO,
                equal_part=p.EqualPart(part=n, parts=order.checks) if split else None,
            )
            for n in range(1, order.checks + 1)
        ],
        lines=lines,
        events=_events(order, lines),
        totals=_ZERO,
    )
    priced = compute_order(draft)
    if not order.payments:
        return priced
    due = {check.seq: check.totals.total for check in priced.checks}
    payments: list[p.Payment] = []
    for pay in order.payments:
        paid = sum(x.amount for x in payments if x.check_id == _check_id(order, pay.check))
        amount = pay.amount if pay.amount is not None else due[pay.check] - paid
        payments.append(
            p.Payment(
                id=uid(f"pay:{pay.key}"),
                check_id=_check_id(order, pay.check),
                shift_id=SHIFT,
                method=p.PaymentMethod(pay.method),
                amount=amount,
                tip=pay.tip,
                tendered=pay.tendered,
                change=pay.tendered - amount - pay.tip if pay.tendered is not None else None,
                reference=pay.reference,
                created_at=pay.when,
                created_by=BETO,
                device_id=DEVICE,
            )
        )
    return compute_order(priced.model_copy(update={"payments": payments}))


OPEN_ORDER = _order(t.OPEN_ORDER)
CLOSED_ORDER = _order(t.CLOSED_ORDER)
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
        # a void is of something a station received; a line taken back before is not one
        voided_lines=sum(
            1 for line in order.lines if line.void is not None and line.sent_at is not None
        ),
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
    opened_at=t.SHIFT_OPENED_AT,
    opened_by=BETO,
    opening_float=t.OPENING_FLOAT,
    status=p.ShiftStatus.open,
    updated_at=t.SHIFT_OPENED_AT,
    # What the server received (v0.8): the opening, from the shift's own tablet.
    received=[
        p.ShiftReceived(
            device_id=DEVICE,
            received_at=t.SHIFT_OPENED_AT,
            opening=p.ShiftOpening(
                device_id=DEVICE,
                opened_at=t.SHIFT_OPENED_AT,
                opened_by=BETO,
                opening_float=t.OPENING_FLOAT,
            ),
        )
    ],
)
CASH_MOVEMENTS = [
    p.CashMovement(
        id=uid(f"cash:{m.key}"),
        shift_id=SHIFT,
        kind=p.CashMovementKind(m.kind),
        amount=m.amount,
        reason_code=m.reason,
        note=m.note,
        corrects_id=uid(f"cash:{m.corrects}") if m.corrects else None,
        expense_category_id=uid(f"expcat:{m.expense_category}") if m.expense_category else None,
        created_at=m.when,
        created_by=BETO,
        authorized_by=STAFF_KEYS[m.authorized_by] if m.authorized_by else None,
        device_id=DEVICE,
    )
    for m in t.CASH_MOVEMENTS
]


def for_device[M: (c.MenuCategory, c.MenuItem)](rows: Iterable[M]) -> list[M]:
    """The menu as a device gets it: with no food-cost target (#1236)."""
    return [m.model_copy(update={"target_food_cost_pct": None}) for m in rows]


def snapshot() -> PosSnapshot:
    return PosSnapshot(
        cursor="0",
        generated_at=at(14, 0),
        tenant=TENANT,
        location=LOCATION,
        settings=POS_SETTINGS,
        menu_categories=for_device(CATEGORIES),
        menu_items=for_device(MENU_ITEMS),
        modifier_groups=MODIFIER_GROUPS,
        areas=AREAS,
        tables=TABLES,
        stations=STATIONS,
        staff=POS_STAFF,
        open_orders=[OPEN_ORDER],
        open_shifts=[OPEN_SHIFT],
        shift_orders=[CLOSED_ORDER],
        cash_movements=CASH_MOVEMENTS,
    )


# Inventory -----------------------------------------------------------------------------------

STORAGE = {a.key: uid(f"storage:{a.key}") for a in t.STORAGE_AREAS}
AREA_KITCHEN, AREA_BAR, AREA_STORE = STORAGE["cocina"], STORAGE["barra"], STORAGE["bodega"]
STORAGE_AREAS = [
    inv.StorageArea(
        id=STORAGE[a.key],
        location_id=LOC,
        name=a.name,
        kind=inv.StorageAreaKind(a.kind),
        sort_order=a.sort_order,
        version=1,
    )
    for a in t.STORAGE_AREAS
]

SUPPLIER = {s.key: _u(t.supplier_id(s.key)) for s in r.SUPPLIERS}
SUPPLIER_NAME = {s.key: s.name for s in r.SUPPLIERS}
SUP_MEAT, SUP_MARKET, SUP_BEER = SUPPLIER["carnes"], SUPPLIER["abasto"], SUPPLIER["bebidas"]
SUPPLIERS = [
    pu.Supplier(
        id=SUPPLIER[s.key],
        name=s.name,
        kind=pu.SupplierKind(s.kind),
        rfc=s.rfc,
        delivery_days=list(t.DELIVERY_DAYS[s.key]),
        version=1,
    )
    for s in r.SUPPLIERS
]

_SIX = D("0.000001")


def _exact_cost(key: str, on: dt.date = TODAY) -> Decimal:
    """Pesos per base unit on a day, unrounded. Today's suadero is this morning's purchase."""
    if key == r.SALSA_VERDE:
        return salsa_cost_per_g(on)
    if key == t.PRICE_RISE and on >= TODAY:
        return t.NEW_PRICE * t.INGREDIENTS[key].per_base
    return base_unit_price(key, on)


def unit_cost(key: str, on: dt.date = TODAY) -> Decimal:
    """Pesos per base unit on a day, as the API shows it."""
    return _exact_cost(key, on).quantize(_SIX)


def _value(qty: Decimal, cost: Decimal) -> int:
    return int((qty * cost * 100).quantize(D(1), rounding=ROUND_HALF_UP))


def _name(key: str) -> str:
    return r.SALSA_VERDE_NAME if key == r.SALSA_VERDE else t.INGREDIENTS[key].name


def _base(key: str) -> BaseUnit:
    return BaseUnit.g if key == r.SALSA_VERDE else BaseUnit(t.INGREDIENTS[key].base_unit)


def _yield(key: str) -> Decimal:
    return D(100) if key == r.SALSA_VERDE else t.INGREDIENTS[key].yield_pct


def _purchase_units(key: str) -> list[inv.PurchaseUnit]:
    if key == r.SALSA_VERDE:
        return []
    if key in t.CASE_OF_24:
        return [inv.PurchaseUnit(name="caja", qty_base=D(24), is_default=True)]
    unit = t.INGREDIENTS[key].unit
    if unit == "pza":
        return []
    return [inv.PurchaseUnit(name=unit, qty_base=D(1000), is_default=True)]


def _levels(key: str) -> list[inv.StockLevel]:
    stock = t.STOCK.get(key)
    if stock is None:
        return []
    return [
        inv.StockLevel(
            location_id=LOC,
            storage_area_id=STORAGE[t.storage_of(key)],
            min_qty=stock.min_qty,
            max_qty=stock.max_qty,
        )
    ]


INGREDIENTS = [
    inv.Ingredient(
        id=ING[key],
        name=_name(key),
        category="preparados" if key == r.SALSA_VERDE else t.INGREDIENTS[key].category,
        base_unit=_base(key),
        purchase_units=_purchase_units(key),
        yield_pct=_yield(key),
        default_supplier_id=None if key == r.SALSA_VERDE else SUPPLIER[t.INGREDIENTS[key].supplier],
        is_prepared=key == r.SALSA_VERDE,
        current_cost=unit_cost(key),
        levels=_levels(key),
        version=1,
    )
    for key in ING
]


def _stock_item(key: str) -> inv.StockItem:
    stock = t.STOCK[key]
    now = t.on_hand(key)
    cost = unit_cost(key)
    status = (
        inv.StockStatus.negative
        if now < 0
        else inv.StockStatus.below_min
        if now < stock.min_qty
        else inv.StockStatus.ok
    )
    return inv.StockItem(
        ingredient_id=ING[key],
        name=_name(key),
        base_unit=_base(key),
        storage_area_id=STORAGE[t.storage_of(key)],
        on_hand=now,
        unit_cost=cost,
        value=_value(now, cost),
        min_qty=stock.min_qty,
        max_qty=stock.max_qty,
        status=status,
        last_counted_at=t.last_counted_at(key),
    )


STOCK = [_stock_item(key) for key in t.STOCK]


def _exact_line_cost(key: str, qty_base: Decimal, on: dt.date = TODAY) -> Decimal:
    """What qty_base usable units cost in pesos, grossed up by the ingredient's yield."""
    return qty_base * 100 / _yield(key) * _exact_cost(key, on)


def _cents(pesos: Decimal) -> int:
    return int((pesos * 100).quantize(D(1), rounding=ROUND_HALF_UP))


def _recipe_line(target: str, key: str, qty: str) -> inv.RecipeLine:
    return inv.RecipeLine(
        id=_u(t.recipe_line_id(target, key)),
        ingredient_id=ING[key],
        qty=D(qty),
        unit=_base(key).value,
        qty_base=D(qty),
        cost=_cents(_exact_line_cost(key, D(qty))),
    )


def _batch_cost(lines: tuple[tuple[str, str], ...], on: dt.date = TODAY) -> Decimal:
    """Pesos for one batch; rounded once, by whoever shows it (money rule: round at the end)."""
    return sum((_exact_line_cost(key, D(qty), on) for key, qty in lines), D(0))


def _recipe(
    target: str,
    kind: inv.RecipeTargetKind,
    target_id: UUID,
    name: str,
    yield_qty: Decimal,
    lines: tuple[tuple[str, str], ...],
) -> inv.Recipe:
    recipe_lines = [_recipe_line(target, key, qty) for key, qty in lines]
    return inv.Recipe(
        id=_u(t.recipe_id(target)),
        target_kind=kind,
        target_id=target_id,
        target_name=name,
        recipe_version=1,
        effective_from=r.FIRST_DAY,
        yield_qty=yield_qty,
        status=inv.RecipeStatus.confirmed,
        lines=recipe_lines,
        cost_per_yield_unit=(_batch_cost(lines) / yield_qty).quantize(_SIX),
        version=1,
    )


RECIPES = [
    _recipe(m.code, inv.RecipeTargetKind.menu_item, item_id(m.code), m.name, D(1), m.recipe)
    for m in t.POS_MENU
    if m.recipe
] + [
    _recipe(
        r.SALSA_VERDE,
        inv.RecipeTargetKind.ingredient,
        ING[r.SALSA_VERDE],
        r.SALSA_VERDE_NAME,
        r.SALSA_VERDE_YIELD,
        r.SALSA_VERDE_RECIPE,
    )
]
RECIPE_OF = {recipe.target_id: recipe for recipe in RECIPES}


_SOURCE = {
    "order_line": inv.MovementSource.order_line,
    "purchase": inv.MovementSource.purchase,
    "production": inv.MovementSource.production,
    "waste": inv.MovementSource.waste,
    "stock_count": inv.MovementSource.stock_count,
    "adjustment": inv.MovementSource.adjustment,
}


def _movement(m: t.Movement) -> inv.StockMovement:
    cost = unit_cost(m.ingredient, m.when.date())
    return inv.StockMovement(
        id=uid(f"mov:{m.key}"),
        location_id=LOC,
        ingredient_id=ING[m.ingredient],
        kind=inv.MovementKind(m.kind),
        qty_delta=m.qty,
        unit_cost=cost,
        value=_value(m.qty, cost),
        occurred_at=m.when,
        business_date=m.when.date(),
        source=_SOURCE[m.source_type],
        source_id=uid(m.source),
        created_by=STAFF_KEYS[m.by] if m.by else None,
        note=m.note,
    )


MOVEMENTS = [_movement(m) for m in t.movements()]


def _waste_value(w: t.Waste) -> int:
    if w.subject_kind == "menu_item":
        return _cents(_batch_cost(t.MENU[w.subject].recipe) * w.qty)
    per = D(1000) if w.unit in ("kg", "l") else D(1)
    return _value(w.qty * per, unit_cost(w.subject))


WASTE = [
    inv.WasteEntry(
        id=uid(f"waste:{w.key}"),
        location_id=LOC,
        subject_kind=inv.WasteSubjectKind(w.subject_kind),
        subject_id=item_id(w.subject) if w.subject_kind == "menu_item" else ING[w.subject],
        subject_name=t.MENU[w.subject].name if w.subject_kind == "menu_item" else _name(w.subject),
        qty=w.qty,
        unit=w.unit,
        reason_code=w.reason,
        note=w.note,
        value=_waste_value(w),
        occurred_at=w.when,
        business_date=TODAY,
        created_by=STAFF_KEYS[w.by] if w.by else None,
        source=inv.WasteSource(w.source),
    )
    for w in t.WASTE
]

_SALSA = RECIPE_OF[ING[r.SALSA_VERDE]]
_CONSUMED = [m for m in MOVEMENTS if m.source_id == uid("prod:salsa_verde") and m.qty_delta < 0]
PRODUCTION = inv.ProductionBatch(
    id=uid("prod:salsa_verde"),
    location_id=LOC,
    recipe_id=_SALSA.id,
    ingredient_id=ING[r.SALSA_VERDE],
    produced_qty=t.PRODUCED_QTY,
    expected_qty=r.SALSA_VERDE_YIELD * t.PRODUCTION_BATCHES,
    unit_cost=(D(-sum(m.value or 0 for m in _CONSUMED)) / 100 / t.PRODUCED_QTY).quantize(_SIX),
    produced_at=t.PRODUCED_AT,
    created_by=CHUY,
    consumed=_CONSUMED,
)

COUNT_ID = uid("count:1")


def count() -> inv.Count:
    lines = [
        inv.CountLine(
            ingredient_id=ING[key],
            name=_name(key),
            base_unit=_base(key),
            storage_area_id=AREA_KITCHEN,
            counted_qty=qty,
            entries=[inv.QtyInUnit(qty=qty, unit=_base(key).value)],
            counted_by=CHUY,
            counted_at=at(8, 20),
        )
        for key, qty in t.COUNTED.items()
    ]
    return inv.Count(
        id=COUNT_ID,
        location_id=LOC,
        storage_area_ids=[AREA_KITCHEN],
        status=inv.CountStatus.closed,
        started_at=t.COUNT_STARTED_AT,
        started_by=CHUY,
        closed_at=t.COUNT_CLOSED_AT,
        closed_by=MARISOL,
        progress=inv.CountProgress(total=len(lines), counted=len(lines)),
        lines=lines,
        version=3,
    )


def variance() -> inv.Variance:
    tolerance = SETTINGS.variance_tolerance_pct
    lines = []
    for key, counted in t.COUNTED.items():
        expected = t.STOCK[key].on_hand
        cost = unit_cost(key)
        diff = counted - expected
        over = expected != 0 and abs(diff) / abs(expected) * 100 > tolerance
        lines.append(
            inv.VarianceLine(
                ingredient_id=ING[key],
                name=_name(key),
                base_unit=_base(key),
                storage_area_id=AREA_KITCHEN,
                expected_qty=expected,
                counted_qty=counted,
                difference_qty=diff,
                unit_cost=cost,
                difference_value=_value(diff, cost),
                tolerance_pct=tolerance,
                over_tolerance=bool(over),
                waste_qty=D(0),  # no waste was logged between the two counts
            )
        )
    lines.sort(key=lambda line: line.difference_value or 0)
    total = sum(line.difference_value or 0 for line in lines)
    over_total = sum(line.difference_value or 0 for line in lines if line.over_tolerance)
    expected_value = sum(_value(line.expected_qty, line.unit_cost or D(0)) for line in lines)
    return inv.Variance(
        count_id=COUNT_ID,
        location_id=LOC,
        closed_at=t.COUNT_CLOSED_AT,
        expected_value=expected_value,
        counted_value=expected_value + total,
        difference_value=total,
        over_tolerance_value=over_total,
        by_area=[
            inv.VarianceGroup(
                storage_area_id=AREA_KITCHEN,
                name=next(a.name for a in t.STORAGE_AREAS if a.key == "cocina"),
                difference_value=total,
                over_tolerance_value=over_total,
            )
        ],
        lines=lines,
    )


# Purchasing ----------------------------------------------------------------------------------


def _change_pct(line: t.PurchaseLine) -> Decimal | None:
    if line.ingredient is None or line.qty_base is None:
        return None
    new = line.qty * line.unit_price / line.qty_base
    old = unit_cost(line.ingredient, TODAY - dt.timedelta(days=1))
    return ((new / old - 1) * 100).quantize(D("0.1"))


def _purchase(purchase: t.Purchase) -> pu.Purchase:
    lines = [
        pu.PurchaseLine(
            id=uid(f"pl:{line.key}"),
            description=line.description,
            ingredient_id=ING[line.ingredient] if line.ingredient else None,
            match=pu.LineMatch.matched if line.ingredient else pu.LineMatch.unmatched,
            qty=line.qty,
            unit=line.unit,
            unit_price=line.unit_price,
            line_total=_cents(line.qty * line.unit_price),
            qty_base=line.qty_base,
            price_change_pct=_change_pct(line),
        )
        for line in purchase.lines
    ]
    subtotal = sum(line.line_total for line in lines)
    tax = _cents(D(subtotal) / 100 * t.TAX_RATE) if purchase.with_iva else 0
    confirmed = purchase.status == "confirmed"
    cfdi = purchase.capture == "cfdi"
    return pu.Purchase(
        id=uid(f"purchase:{purchase.key}"),
        location_id=LOC,
        supplier_id=SUPPLIER[purchase.supplier],
        supplier_name=SUPPLIER_NAME[purchase.supplier],
        status=pu.PurchaseStatus(purchase.status),
        capture=pu.CaptureMethod(purchase.capture),
        document_date=TODAY,
        received_at=purchase.received_at,
        cfdi_uuid=uid(f"cfdi:{purchase.key}") if cfdi else None,
        file_id=uid("file:cfdi") if cfdi else None,
        subtotal=subtotal,
        tax=tax,
        total=subtotal + tax,
        created_by=MARISOL,
        confirmed_by=MARISOL if confirmed else None,
        confirmed_at=purchase.received_at if confirmed else None,
        version=2 if confirmed else 1,
        lines=lines,
    )


PURCHASES = [_purchase(purchase) for purchase in t.PURCHASES]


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


def _in_purchase_unit(key: str, qty: Decimal) -> str:
    """'6.8 kg', '12 pza': how a person writes an order to a supplier."""
    unit = t.INGREDIENTS[key].unit
    shown = qty / 1000 if unit in ("kg", "l") else qty
    return f"{shown.normalize():f} {unit}"


def reorder() -> pu.ReorderSuggestions:
    by_supplier: dict[str, list[pu.ReorderLine]] = {}
    text: dict[str, list[str]] = {}
    for key, stock in t.STOCK.items():
        now = t.on_hand(key)
        if key == r.SALSA_VERDE or now >= stock.min_qty:
            continue
        need = stock.max_qty - now
        cost = unit_cost(key)
        supplier = t.INGREDIENTS[key].supplier
        by_supplier.setdefault(supplier, []).append(
            pu.ReorderLine(
                ingredient_id=ING[key],
                name=_name(key),
                on_hand=now,
                min_qty=stock.min_qty,
                max_qty=stock.max_qty,
                suggested_qty=need,
                last_unit_price=cost,
                estimated_cost=_value(need, cost),
            )
        )
        text.setdefault(supplier, []).append(f"- {_name(key)}: {_in_purchase_unit(key, need)}")
    header = f"Pedido {r.TENANT_NAME} ({LOCATION.name}):"
    return pu.ReorderSuggestions(
        location_id=LOC,
        generated_at=at(14, 0),
        groups=[
            pu.ReorderGroup(
                supplier_id=SUPPLIER[supplier],
                supplier_name=SUPPLIER_NAME[supplier],
                lines=lines,
                estimated_total=sum(line.estimated_cost or 0 for line in lines),
                share_text_es="\n".join([header, *text[supplier]]),
            )
            for supplier, lines in by_supplier.items()
        ],
    )


CAPTURE_USAGE = pu.CaptureUsage(
    period=TODAY.strftime("%Y-%m"), used=t.CAPTURES_USED, cap=t.CAPTURE_CAP
)

# Costing -------------------------------------------------------------------------------------


def _net(price: int) -> int:
    return int((D(price) / (1 + t.TAX_RATE)).quantize(D(1), rounding=ROUND_HALF_UP))


def _cost_on(code: str, on: dt.date = TODAY) -> int:
    """One unit of a menu item in centavos, rounded once."""
    return _cents(_batch_cost(t.MENU[code].recipe, on))


def food_cost_pct(code: str, on: dt.date = TODAY) -> Decimal:
    return (D(_cost_on(code, on)) / D(_net(t.menu_price(code))) * 100).quantize(D("0.1"))


def effective_target(item: c.MenuItem) -> tuple[Decimal, f.TargetSource]:
    """#1236: the dish's own target, else its category's, else the restaurant's, as the server."""
    if item.target_food_cost_pct is not None:
        return item.target_food_cost_pct, "dish"
    for category in CATEGORIES:
        if category.id == item.category_id and category.target_food_cost_pct is not None:
            return category.target_food_cost_pct, "category"
    return SETTINGS.target_food_cost_pct, "restaurant"


def dish_cost(
    item: c.MenuItem, target_of: tuple[Decimal, f.TargetSource] | None = None
) -> f.DishCost:
    """`target_of`: the target and where it comes from, when the caller knows a newer one than
    the demo's (the mock remembers what a PATCH changed)."""
    cost = _cost_on(_CODE[item.id]) if item.id in RECIPE_OF else None
    return dish_at_cost(item, cost, target_of or effective_target(item))


def dish_at_cost(
    item: c.MenuItem, cost: int | None, target_of: tuple[Decimal, f.TargetSource]
) -> f.DishCost:
    """A dish that costs `cost` centavos a portion; None: no recipe, or a price is missing."""
    target, source = target_of
    net = _net(item.price)
    if cost is None:
        return f.DishCost(
            menu_item_id=item.id,
            name=item.name,
            category_id=item.category_id,
            price=item.price,
            price_net=net,
            target_food_cost_pct=target,
            target_source=source,
            over_target=False,
            confidence=f.CostConfidence.missing,
        )
    pct = (D(cost) / D(net) * 100).quantize(D("0.1"))
    fee = int(
        (D(item.price) * SETTINGS.card_fee_pct / 100 * D("1.16")).quantize(
            D(1), rounding=ROUND_HALF_UP
        )
    )
    suggested = (
        int((D(cost) / (target / 100) * (1 + t.TAX_RATE) / 100).quantize(D(1), rounding=ROUND_UP))
        * 100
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
        target_source=source,
        over_target=pct > target,
        suggested_price=suggested if pct > target else None,
        confidence=f.CostConfidence.confirmed,
    )


def dish_cost_detail(
    item: c.MenuItem, target_of: tuple[Decimal, f.TargetSource] | None = None
) -> f.DishCostDetail:
    base = dish_cost(item, target_of)
    recipe = RECIPE_OF.get(item.id)
    components = []
    for line in recipe.lines if recipe else []:
        key = ING_KEY[line.ingredient_id]
        components.append(
            f.CostComponent(
                ingredient_id=line.ingredient_id,
                name=_name(key),
                qty_base=line.qty_base,
                base_unit=_base(key),
                unit_cost=unit_cost(key),
                cost=line.cost,
                share_pct=(D(line.cost or 0) / D(base.cost) * 100).quantize(D("0.1"))
                if base.cost
                else None,
                price_changed_on=TODAY if key == t.PRICE_RISE else None,
                is_prepared=key == r.SALSA_VERDE,
            )
        )
    return f.DishCostDetail(
        **base.model_dump(),
        recipe_id=recipe.id if recipe else None,
        as_of=TODAY,
        components=components,
    )


# TM-629: a dish with no category (the importer can make them) is costed like any other, so a
# screen sees `category_id: null`. It copies the cost of P002 and is not in the catalog (MenuItem
# needs a category), so only the costing routes list it.
UNCATEGORIZED_DISH_ID = uid("dish:uncategorized")
_UNCATEGORIZED = {
    "menu_item_id": UNCATEGORIZED_DISH_ID,
    "name": "Platillo del día",
    "category_id": None,
}


TargetOf = Callable[[c.MenuItem], tuple[Decimal, f.TargetSource]]


def _restaurant_target() -> tuple[Decimal, f.TargetSource]:
    return SETTINGS.target_food_cost_pct, "restaurant"


def dish_costs(
    category_id: UUID | None = None, target_of: TargetOf = effective_target
) -> list[f.DishCost]:
    rows = [
        dish_cost(m, target_of(m))
        for m in MENU_ITEMS
        if category_id is None or m.category_id == category_id
    ]
    if category_id is None:  # no category: the restaurant's target
        copy = dish_cost(ITEM[item_id("P002")], _restaurant_target())
        rows.append(copy.model_copy(update=_UNCATEGORIZED))
    return rows


def dish_cost_detail_of(
    menu_item_id: UUID, target_of: TargetOf = effective_target
) -> f.DishCostDetail | None:
    if menu_item_id == UNCATEGORIZED_DISH_ID:
        base = dish_cost_detail(ITEM[item_id("P002")], _restaurant_target())
        return base.model_copy(update=_UNCATEGORIZED)
    if menu_item_id not in ITEM:
        return None
    return dish_cost_detail(ITEM[menu_item_id], target_of(ITEM[menu_item_id]))


PRICE_HISTORY = [
    f.IngredientPricePoint(
        effective_from=r.FIRST_DAY - dt.timedelta(days=16),
        unit_price=unit_cost(t.PRICE_RISE, TODAY - dt.timedelta(days=1)),
        source=f.PriceSource.cfdi,
        supplier_id=SUP_MEAT,
        supplier_name=SUPPLIER_NAME["carnes"],
    ),
    f.IngredientPricePoint(
        effective_from=TODAY,
        unit_price=unit_cost(t.PRICE_RISE),
        source=f.PriceSource.purchase,
        supplier_id=SUP_MEAT,
        supplier_name=SUPPLIER_NAME["carnes"],
        purchase_id=uid("purchase:1"),
        change_pct=PURCHASES[0].lines[0].price_change_pct,
    ),
]

# Finance -------------------------------------------------------------------------------------
# The week's totals below are written by hand: the seed's sales end in October, and the income
# statement and dashboard will compute them from orders (TM-196, TM-198).

EXPENSE_CATEGORY = {k.key: uid(f"expcat:{k.key}") for k in t.EXPENSE_CATEGORIES}
EXP_RENT, EXP_UTIL, EXP_MAINT, EXP_SUPPLIES = (
    EXPENSE_CATEGORY[k] for k in ("renta", "servicios", "mantenimiento", "insumos")
)
EXPENSE_CATEGORIES = [
    f.ExpenseCategory(
        id=EXPENSE_CATEGORY[k.key], name=k.name, kind=f.ExpenseKind(k.kind), version=1
    )
    for k in t.EXPENSE_CATEGORIES
]
EXPENSES = [
    f.Expense(
        id=uid(f"exp:{e.key}"),
        location_id=LOC,
        category_id=EXPENSE_CATEGORY[e.category],
        amount=e.amount,
        business_date=e.day,
        payment_method=p.PaymentMethod(e.method),
        description=e.description,
        cash_movement_id=uid(f"cash:{e.cash_movement}") if e.cash_movement else None,
        created_by=STAFF_KEYS[e.by],
        created_at=e.when,
        version=1,
    )
    for e in t.EXPENSES
]
RECURRING = [
    f.RecurringExpense(
        id=uid(f"rec:{x.key}"),
        location_id=LOC,
        category_id=EXPENSE_CATEGORY[x.category],
        name=x.name,
        amount=x.amount,
        period=f.RecurringPeriod.monthly,
        proration=f.Proration.open_days,
        starts_on=t.RECURRING_SINCE,
        version=1,
    )
    for x in t.RECURRING
]


# TM-1357: sales goals, Monday..Sunday, without IVA. Centro has the whole week; the second branch
# has no Tuesday, so a screen can show a missing day. (The mock's /locations lists Centro alone.)
def _goals(amounts: dict[int, int]) -> list[f.SalesGoalDay]:
    return [f.SalesGoalDay(weekday=day, amount=amount) for day, amount in amounts.items()]


SALES_GOALS = [
    f.SalesGoalWeek(
        location_id=LOC,
        goals=_goals(
            {1: 1_800_000, 2: 2_000_000, 3: 2_200_000, 4: 2_400_000,
             5: 3_400_000, 6: 4_200_000, 7: 3_000_000}
        ),
    ),
    f.SalesGoalWeek(
        location_id=_u(t.location_id("L2")),
        goals=_goals(
            {1: 1_500_000, 3: 1_800_000, 4: 2_000_000,
             5: 2_900_000, 6: 3_500_000, 7: 2_600_000}
        ),
    ),
]  # fmt: skip
WEEK_START, WEEK_END = t.PAYROLL_WEEK
PAYROLL = [
    f.PayrollEntry(
        id=uid("payroll:w48"),
        location_id=LOC,
        period_start=WEEK_START,
        period_end=WEEK_END,
        amount=t.PAYROLL_AMOUNT,
        version=1,
    ),
]


def fixed_cost_of(amount: int, first: dt.date, last: dt.date) -> int:
    """What a monthly cost charges to the OPEN days first..last of one month, as the real income
    statement does (TM-194): the month's amount over its open days, each day the whole number of
    centavos below it, and the leftover on the month's last open day."""
    month = [
        first.replace(day=n)
        for n in range(1, 32)
        if _has_day(first, n) and first.replace(day=n).isoweekday() not in t.CLOSED_WEEKDAYS
    ]
    each = amount // len(month)
    return sum(
        amount - (len(month) - 1) * each if d == month[-1] else each
        for d in month
        if first <= d <= last
    )


def _has_day(month: dt.date, day: int) -> bool:
    try:
        month.replace(day=day)
    except ValueError:
        return False
    return True


QUALITY = f.StatementQuality(
    cogs_basis=f.CogsBasis.theoretical,
    sales_without_recipe_pct=D("12.4"),
    missing_es=[
        "Margen poco confiable: 12 % de las ventas no tiene receta",
        "Falta la nómina del 30 de noviembre al 6 de diciembre",
        "Sin costo de lo vendido ni comisiones del 1 al 15 de octubre "
        "(ventas importadas de Soft Restaurant)",
    ],
)


# the week before had every day's costs: a comparison with it compares everything (#1374)
PREVIOUS_QUALITY = QUALITY.model_copy(update={"missing_es": QUALITY.missing_es[:2]})


# No terminals in the demo: its card fees are all at the general percentage, as they were
CARD_TERMINALS: list[f.CardTerminal] = []


def _card_parts(card_fees: int) -> list[f.CardTerminalFee]:
    if not card_fees:
        return []
    pct = SETTINGS.card_fee_pct
    return [
        f.CardTerminalFee(
            terminal_id=None,
            name=None,
            fee_pct=pct,
            charged=round(card_fees * 100 / (pct * D("1.16"))),
            fee=card_fees,
        )
    ]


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
    gross = net_sales - cogs - waste
    profit = gross - expenses - payroll - card_fees
    names = {k.key: k.name for k in t.EXPENSE_CATEGORIES}
    return f.StatementLines(
        net_sales=net_sales,
        cost_of_goods=cogs,
        gross_profit=gross,
        expenses_by_category=[
            f.CategoryAmount(category_id=EXP_RENT, name=names["renta"], amount=rent),
            f.CategoryAmount(category_id=EXP_UTIL, name=names["servicios"], amount=utilities),
            f.CategoryAmount(
                category_id=EXP_MAINT, name=names["mantenimiento"], amount=maintenance
            ),
        ],
        expenses=expenses,
        payroll=payroll,
        card_fees=card_fees,
        card_fees_by_terminal=_card_parts(card_fees),
        net_profit=profit,
        net_margin_pct=(D(profit) / D(net_sales) * 100).quantize(D("0.1")) if net_sales else None,
        tips=tips,
        discounts=discounts,
        waste_value=waste,
        inventory_shortage=0,  # no count closed in the demo week
    )


# How the demo week's totals spread over the days of a requested range (Monday..Sunday).
_DAY_WEIGHTS = (10, 12, 14, 16, 22, 26, 18)


def _spread(value: int, days: list[dt.date]) -> list[int]:
    """`value` split by weekday weight over `days`; the parts add up to `value` exactly."""
    total = sum(_DAY_WEIGHTS[d.weekday()] for d in days)
    parts, done, before = [], 0, 0
    for d in days:
        done += _DAY_WEIGHTS[d.weekday()]
        upto = value * done // total
        parts.append(upto - before)
        before = upto
    return parts


def income_statement(
    granularity: f.Granularity = f.Granularity.total,
    start: dt.date | None = None,
    end: dt.date | None = None,
) -> f.IncomeStatement:
    rent = fixed_cost_of(t.RECURRING[0].amount, WEEK_START, WEEK_END)
    light = fixed_cost_of(t.RECURRING[1].amount, WEEK_START, WEEK_END)
    plumber = next(e.amount for e in t.EXPENSES if e.key == "plomero")
    amounts = (
        18450000,
        6280000,
        rent,
        light,
        plumber,
        t.PAYROLL_AMOUNT,
        310000,
        1620000,
        215000,
        86000,
    )
    quality = QUALITY
    if start is not None and end is not None and end < dt.date(2026, 11, 30):
        quality = PREVIOUS_QUALITY
        # Only windows that end before the frozen demo clock's week (2026-11-30) are "the previous
        # one": the dashboard's previous figures (sales 171,200, insumos 56,500, profit 79,000),
        # the maintenance taking up the slack. Fixed date, never the real one.
        payroll, fees = 2378000, 230000  # less than the week's, so the previous profit stays
        spent = 17120000 - 5650000 - 72000 - 7900000  # 72000 = that week's waste
        amounts = (
            17120000,
            5650000,
            rent,
            light,
            spent - rent - light - payroll - fees,
            payroll,
            fees,
            1480000,
            190000,
            72000,
        )
    total = f.StatementPeriod(
        start=WEEK_START, end=WEEK_END, quality=quality, lines=_statement_lines(*amounts)
    )
    periods = [total]
    if granularity == f.Granularity.day and start is not None and end is not None:
        # The mock's totals are the demo week's whatever the range: the days of the requested range
        # share them, so the daily profits add up to the total's.
        days = [start + dt.timedelta(n) for n in range(min((end - start).days + 1, 366))]
        shares = [_spread(v, days) for v in amounts]
        periods = [
            f.StatementPeriod(
                start=d,
                end=d,
                quality=quality,
                lines=_statement_lines(*(share[i] for share in shares)),
            )
            for i, d in enumerate(days)
        ]
    return f.IncomeStatement(
        location_id=LOC,
        start=WEEK_START,
        end=WEEK_END,
        granularity=granularity,
        periods=periods,
        total=total,
    )


def _perf(code: str, units: str, net_sales: int, margin: int | None = None) -> f.ItemPerformance:
    return f.ItemPerformance(
        menu_item_id=item_id(code),
        name=t.MENU[code].name,
        units=D(units),
        net_sales=net_sales,
        margin=margin,
        food_cost_pct=food_cost_pct(code) if margin is not None else None,
    )


# Units of the demo week for the costed dishes besides the three hand-set ones. Their sales and
# margin follow from the menu price and the recipe cost (net of IVA; cost = recipe cost x units).
_WEEK_UNITS = {
    "P002": "130",
    "P003": "70",
    "P004": "110",
    "P005": "95",
    "P010": "60",
    "P020": "140",
    "P023": "45",
    "P025": "75",
    "P040": "120",
    "P041": "85",
    "P043": "310",
    "P046": "90",
}


def _dish_week(code: str, units: str) -> f.ItemPerformance:
    net = _net(t.menu_price(code)) * int(units)
    return _perf(code, units, net, net - _cost_on(code) * int(units))


def _ranked_dishes() -> tuple[list[f.ItemPerformance], list[f.ItemPerformance]]:
    """Top 5 and bottom 5 by margin, ties by name. The flan has no recipe, so no margin: it never
    leads and would only fill the bottom when fewer than 5 dishes have one."""
    dishes = [
        _perf("P001", "613", 3434500, 2310600),
        _perf("P009", "182", 1333600, 787100),
        _perf("P048", "224", 868900, 466400),
        *(_dish_week(code, units) for code, units in _WEEK_UNITS.items()),
    ]
    by_margin = sorted(dishes, key=lambda i: (i.margin or 0, i.name))
    return list(reversed(by_margin[-5:])), by_margin[:5]


def dashboard() -> f.Dashboard:
    top, bottom = _ranked_dishes()
    lines = income_statement().total.lines
    return f.Dashboard(
        location_id=LOC,
        start=WEEK_START,
        end=WEEK_END,
        net_sales=f.Metric(value=lines.net_sales, previous=17120000, change_pct=D("7.8")),
        cost_of_goods=f.Metric(value=lines.cost_of_goods, previous=5650000, change_pct=D("11.2")),
        gross_margin_pct=f.PctMetric(
            value=(D(lines.gross_profit) * 100 / lines.net_sales).quantize(D("0.0001")),
            previous=D("66.5771"),  # (171,200 - 56,500 - 720) / 171,200
        ),
        net_profit=f.Metric(
            value=lines.net_profit,
            previous=7900000,
            change_pct=((D(lines.net_profit) / D(7900000) - 1) * 100).quantize(D("0.1")),
        ),
        tickets=f.CountMetric(value=1312, previous=1240),
        average_ticket=f.Metric(value=14062, previous=13806, change_pct=D("1.9")),
        top_items=top,
        bottom_items=bottom,
        open_alerts=len(ALERTS),
        detected_losses=f.DetectedLosses(
            variance_over_tolerance=-variance().over_tolerance_value,
            waste=sum(w.value or 0 for w in WASTE),
            price_increases_caught=39600,
            total=-variance().over_tolerance_value + sum(w.value or 0 for w in WASTE) + 39600,
            has_count=True,
        ),
        quality=QUALITY,
    )


def sales_report(group_by: f.SalesGroupBy) -> f.SalesReport:
    rows = [
        f.SalesRow(
            key=str(item_id("P001")),
            label=t.MENU["P001"].name,
            units=D("613"),
            net_sales=3434500,
            discounts=60000,
            voids_count=6,
            voids_amount=39000,
        ),
        f.SalesRow(
            key=str(item_id("P048")),
            label=t.MENU["P048"].name,
            units=D("224"),
            net_sales=868900,
            discounts=0,
            voids_count=3,
            voids_amount=13500,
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
            units=D("837"),
            tickets=1312,
            net_sales=4303400,
            discounts=60000,
            voids_count=9,
            voids_amount=52500,
            tips=1620000,
        ),
    )


def _pct(value: Decimal | None) -> str:
    return f"{(value or D(0)).normalize():f}"


def _pesos(value: Decimal) -> str:
    return f"${value.normalize():f}"


_RISE_DISHES = [m.code for m in t.POS_MENU if t.PRICE_RISE in dict(m.recipe)]
_REORDER = reorder().groups[0]
_AGUACATE = t.STOCK["aguacate"]
_AGUACATE_LINE = next(line for line in _REORDER.lines if line.ingredient_id == ING["aguacate"])
# The seed has no alert rows: the alert job writes them (TM-212). Until then a reset database
# answers GET /v1/alerts with none, and the mock with these two.
ALERTS = [
    f.Alert(
        id=uid(f"alert:{t.PRICE_RISE}"),
        location_id=LOC,
        kind=f.AlertKind.price_increase,
        severity=f.AlertSeverity.urgent,
        status=f.AlertStatus.open,
        title_es=f"El {_name(t.PRICE_RISE).lower()} subió "
        f"{_pct(PURCHASES[0].lines[0].price_change_pct)} %",
        body_es=f"Pasó de {_pesos(t.OLD_PRICE)} a {_pesos(t.NEW_PRICE)} por kg con "
        f"{SUPPLIER_NAME['carnes']}. En los {t.MENU[_RISE_DISHES[0]].name.lower()} el costo sube "
        f"de {food_cost_pct(_RISE_DISHES[0], TODAY - dt.timedelta(days=1))} % a "
        f"{food_cost_pct(_RISE_DISHES[0])} % del precio.",
        subject_kind=f.AlertSubjectKind.ingredient,
        subject_id=ING[t.PRICE_RISE],
        data={
            "old_unit_price": str(
                unit_cost(t.PRICE_RISE, TODAY - dt.timedelta(days=1)).normalize()
            ),
            "new_unit_price": str(unit_cost(t.PRICE_RISE).normalize()),
            "change_pct": str(PURCHASES[0].lines[0].price_change_pct),
            "affected_menu_item_ids": [str(item_id(code)) for code in _RISE_DISHES],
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
        body_es=f"Hay {_in_purchase_unit('aguacate', t.on_hand('aguacate'))} y el mínimo es "
        f"{_in_purchase_unit('aguacate', _AGUACATE.min_qty)}. Sugerencia: pedir "
        f"{_in_purchase_unit('aguacate', _AGUACATE_LINE.suggested_qty)} a "
        f"{_REORDER.supplier_name}.",
        subject_kind=f.AlertSubjectKind.ingredient,
        subject_id=ING["aguacate"],
        data={
            "on_hand": str(t.on_hand("aguacate")),
            "min_qty": str(_AGUACATE.min_qty),
            "suggested_qty": str(_AGUACATE_LINE.suggested_qty),
        },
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
