"""What the restaurant sells and where people sit: menu, modifiers, floor and prep stations.

The back office writes these; a POS device reads them from the snapshot and the pull.
Prices include IVA and are per location. A price change never rewrites past sales.
"""

import unicodedata
from decimal import Decimal
from enum import StrEnum
from typing import Any
from uuid import UUID

from pydantic import AwareDatetime, Field, field_validator

from tamal_contracts.common import (
    Cents,
    Model,
    Name,
    NonNegativeCents,
    Pct,
    PositiveCents,
    Qty,
    Rate,
)

_OPEN_PRICE = (
    "Since v0.16 (#310): 'precio abierto', priced when it is sold (market fish, the daily "
    "special). Its price and quantity are not compared with the menu's (since #746, proposed), "
    "but a POS line of it under 1 peso (per kilo when sold by weight) or under its own floor "
    "`min_price` (since v0.37.0, #750), or charging less than 1 peso in all, or with another "
    "tax rate or option than the catalog's, raises `price_changed` and holds the sale for "
    "review; so does a line of any other item at another price than the menu's "
    "that day. Set by who may change the menu (`catalog.write`), "
    "on the real API too since v0.18 (#462)."
)
_SOLD_BY_WEIGHT = (
    "Since v0.18 (#462): 'se vende por peso'. `price` is per kilo, and a POS line of it has its "
    "quantity in kilos: 0.35 of 'Arrachera por kilo' at 48000 is 16800. Any quantity from 1 g "
    "(0.001) that charges something is fine; the line's `price` is still checked against the "
    "menu's (another one, a weight under 0.001 since v0.21, or a weight that charges 0 centavos, "
    "raises `price_changed`). A fraction of an item without the mark (or open price) raises it. "
    "Set by who may change the menu (`catalog.write`)."
)
_MIN_WEIGHT = (
    "Since v0.24.0 (#477, proposed): the least, in kilos, a POS line of an item sold by weight "
    "may weigh, 0.1 for 'Arrachera por kilo'. A new line under it raises `price_changed` and "
    "holds the sale for review. From 0.001 (1 g) to 1000. Null: none set, and the 1 g floor "
    "stays. It counts only while `sold_by_weight` is true. Set by who may change the menu "
    "(`catalog.write`)."
)
_MIN_PRICE = (
    "Since v0.37.0 (#750, proposed): the dish's own price floor, in centavos (per kilo when sold "
    "by weight), for an `open_price` item: the tablet refuses a lower typed price, and a POS "
    "line whose `price`, or whose price after its money-off options, is under it, or a part of a "
    "plate of an item not sold by weight, raises `price_changed` and holds the sale for review "
    "(the sale is stored either way). It adds to the 1 peso floor, never lowers it. "
    "Null: none set. It counts only while `open_price` is true. "
    "Set by who may change the menu (`catalog.write`)."
)
OFF_MENU_PIN_ABOVE = 30000
"""#1930 (proposed, recommended default "platillo-libre", waiter loop r78): the default of
`Location.off_menu_pin_above`, in centavos with IVA ($300.00 a unit)."""

_OFF_MENU = (
    'Since #1930 (proposed, recommended default "platillo-libre"): the item a POS '
    'rings a dish that is not on the menu as ("Fuera de menú": the guest asks for something the '
    "menu does not have). The app never shows it as a tile or a search result; it offers it from "
    "an empty search, with the name the waiter typed (the line's `name`), a typed price (the "
    "line's `price`, like `open_price`), a whole quantity and a station (the line's "
    "`station_id`). A line of it is checked as an open price (the 1 peso floor, its tax rate, no "
    "options, no fraction) and, above the location's `Location.off_menu_pin_above` a unit, needs "
    "a manager's proven `OrderLine.price_approval`; without one the sale is stored and raises "
    "`price_changed` (never refused). The corte lists its lines apart "
    "(`ShiftReport.off_menu_items`). At most one per location's catalog. On the real API none "
    "is marked yet (#1937): always false there."
)
_TARGET = (
    "Since v0.83.0 (#1236): the food-cost target of {what}, in percent points ('30' is 30 %), "
    "0 to 100. The effective target of a dish is its own, else its category's, else the "
    "restaurant's (`TenantSettings.target_food_cost_pct`); `DishCost.target_source` says which. "
    "Null: none set here, the next level applies. On a PATCH, null clears it and leaving it out "
    "changes nothing. Set by who may change the menu (`catalog.write`). Read on the back-office "
    "routes only: a POS device is sent null."
)


def _target(what: str) -> Any:
    return Field(default=None, description=_TARGET.format(what=what))


def _percent(pct: Decimal | None) -> Decimal | None:
    if pct is not None and not 0 <= pct <= 100:
        raise ValueError("a percentage from 0 to 100")
    return pct


def _min_kg() -> Any:
    return Field(default=None, ge=Decimal("0.001"), le=Decimal("1000"), description=_MIN_WEIGHT)


class MenuItemKind(StrEnum):
    dish = "dish"
    drink = "drink"
    combo = "combo"
    other = "other"


class MenuCategory(Model):
    id: UUID
    name: Name
    parent_id: UUID | None = None
    sort_order: int = 0
    is_active: bool = True
    target_food_cost_pct: Pct | None = _target("the dishes of the category")
    version: int


class MenuCategoryCreate(Model):
    name: Name
    parent_id: UUID | None = None
    sort_order: int = 0


class MenuCategoryUpdate(Model):
    name: Name | None = None
    parent_id: UUID | None = None
    sort_order: int | None = None
    is_active: bool | None = None
    target_food_cost_pct: Pct | None = _target("the dishes of the category")
    version: int | None = None

    _check_target = field_validator("target_food_cost_pct")(_percent)


class Allergen(StrEnum):
    """Since v0.104.0 (#1544, proposed): the allergens a dish can be marked with, in this order
    (NOM-051's list of declared allergens, plus sesame, mustard and celery). The screen names them
    in Spanish: Cacahuate, Nueces, Leche, Huevo, Trigo/gluten, Soya, Pescado, Mariscos (crustaceans
    and molluscs), Ajonjolí, Mostaza, Apio, Sulfitos."""

    peanut = "peanut"
    tree_nuts = "tree_nuts"
    milk = "milk"
    egg = "egg"
    gluten = "gluten"
    soy = "soy"
    fish = "fish"
    shellfish = "shellfish"
    sesame = "sesame"
    mustard = "mustard"
    celery = "celery"
    sulfites = "sulfites"


DESCRIPTION_MAX = 240
_DESCRIPTION = (
    "Since v0.104.0 (#1544, proposed): what the dish has, as the restaurant writes it for the "
    "staff ('Tortilla de maíz, cerdo al pastor, piña, cebolla y cilantro'). Trimmed; null: none."
)
_ALLERGENS = (
    "Since v0.104.0 (#1544, proposed): the allergens the restaurant says the dish contains, once "
    "each, in `Allergen` order. Empty: the restaurant has not said; a screen then says it has no "
    "allergen information, never that the dish is free of them."
)


def _description(value: str | None) -> str | None:
    """A write's description: trimmed, 1 to 240 characters, no invisible or control characters
    (a line break or a tab is fine), so it never shows as an empty line on a tablet."""
    if value is None:
        return None
    kept = value.strip()
    if not kept or len(kept) > DESCRIPTION_MAX:
        raise ValueError(f"a description has 1 to {DESCRIPTION_MAX} characters")
    if any(unicodedata.category(ch) in ("Cc", "Cf") and ch not in "\n\t" for ch in kept):
        raise ValueError("a description has no invisible or control characters")
    return kept


def _shown_description(value: str | None) -> str | None:
    """A read never fails on what a row holds (a snapshot carries the whole menu): trimmed, a
    blank one is none."""
    if value is None:
        return None
    return value.strip() or None


def _allergens(value: list[Allergen] | None) -> list[Allergen] | None:
    if value is None:
        return None
    chosen = set(value)
    return [a for a in Allergen if a in chosen]


class SoldOutUntil(StrEnum):
    """#1728 (proposed, v0.178.0, recommended default "agotado-por-hoy"): how long a mark
    "agotado" lasts."""

    day_end = "day_end"
    """"Por hoy", the default: until the start of the location's next business day (its
    `business_day_cutoff` in its time zone, the boundary the corte uses), then for sale again by
    itself, with no tap and no night job."""
    removed = "removed"
    """"Hasta que lo quite": until someone puts it back ("Hay de nuevo")."""


class SoldOut(Model):
    """#1728 (proposed, v0.178.0): the mark that keeps a dish sold out, for the "Agotados" list
    ("Toño · 21:04 · por hoy")."""

    since: AwareDatetime | None = Field(
        description="The mark's own clock (`changed_at`); null for a mark the back office made "
        "before the server kept one."
    )
    ends_at: AwareDatetime | None = Field(
        description="When it ends by itself, decided by the server: the start of the location's "
        'next business day after `since` ("Por hoy"). Null: until someone puts it back '
        '("Hasta que lo quite", and every mark of the back office). A device shows the dish for '
        "sale from this instant on its estimate of the server's clock, never its own midnight."
    )
    by: UUID | None = Field(
        description="The person who marked it (the cook of the PIN session or the manager who "
        "typed their PIN); null from the back office."
    )


class MenuItem(Model):
    id: UUID
    name: Name
    short_name: str | None = Field(default=None, max_length=24, description="For kitchen tickets.")
    description: str | None = Field(default=None, description=_DESCRIPTION)
    allergens: list[Allergen] = Field(default=[], max_length=len(Allergen), description=_ALLERGENS)
    category_id: UUID
    kind: MenuItemKind
    price: NonNegativeCents = Field(description="With IVA, for the location asked for.")
    tax_rate: Rate
    station_id: UUID | None = Field(
        default=None, description="Where its ticket prints. None = nowhere."
    )
    modifier_group_ids: list[UUID] = Field(default=[], description="In the order they are asked.")
    sku: str | None = None
    sort_order: int = 0
    is_active: bool = Field(default=True, description="False = archived: hidden, kept for reports.")
    is_available: bool = Field(
        default=True,
        description="False = sold out ('86'). Since v0.178.0 (#1728) as of the server's clock "
        'when read: a mark "Por hoy" whose `sold_out.ends_at` has passed reads true.',
    )
    sold_out: SoldOut | None = Field(
        default=None,
        description="Since v0.178.0 (#1728, proposed): who marked it, when, and when it ends by "
        "itself; null while the dish is for sale.",
    )
    has_recipe: bool = Field(
        default=False, description="Without a recipe a sale cannot discount stock."
    )
    open_price: bool = Field(default=False, description=_OPEN_PRICE)
    sold_by_weight: bool = Field(default=False, description=_SOLD_BY_WEIGHT)
    min_weight_kg: Qty | None = _min_kg()
    min_price: PositiveCents | None = Field(default=None, description=_MIN_PRICE)
    off_menu: bool = Field(default=False, description=_OFF_MENU)
    target_food_cost_pct: Pct | None = _target("the dish")
    version: int

    _check_description = field_validator("description")(_shown_description)
    _check_allergens = field_validator("allergens")(_allergens)


class MenuItemCreate(Model):
    name: Name
    short_name: str | None = Field(default=None, max_length=24)
    description: str | None = Field(default=None, description=_DESCRIPTION)
    allergens: list[Allergen] = Field(default=[], max_length=len(Allergen), description=_ALLERGENS)
    category_id: UUID
    kind: MenuItemKind = MenuItemKind.dish
    price: NonNegativeCents
    location_id: UUID | None = Field(default=None, description="None = the same price everywhere.")
    tax_rate: Rate | None = Field(default=None, description="None = the tenant's default.")
    station_id: UUID | None = None
    modifier_group_ids: list[UUID] = []
    sku: str | None = None
    sort_order: int = 0
    open_price: bool = Field(default=False, description=_OPEN_PRICE)
    sold_by_weight: bool = Field(default=False, description=_SOLD_BY_WEIGHT)
    min_weight_kg: Qty | None = _min_kg()
    min_price: PositiveCents | None = Field(default=None, description=_MIN_PRICE)

    _check_description = field_validator("description")(_description)
    _check_allergens = field_validator("allergens")(_allergens)


class MenuItemUpdate(Model):
    name: Name | None = None
    short_name: str | None = Field(default=None, max_length=24)
    description: str | None = Field(default=None, description=f"{_DESCRIPTION} A null clears it.")
    allergens: list[Allergen] | None = Field(
        default=None,
        max_length=len(Allergen),
        description=f"{_ALLERGENS} The whole list: `[]` clears it; never null.",
    )
    category_id: UUID | None = None
    kind: MenuItemKind | None = None
    price: NonNegativeCents | None = None
    location_id: UUID | None = Field(
        default=None,
        description="Which location the new price, tax rate, station and is_available are for. "
        "None: the item's own location, or every location for an item every location sells.",
    )
    tax_rate: Rate | None = None
    station_id: UUID | None = None
    modifier_group_ids: list[UUID] | None = None
    sku: str | None = None
    sort_order: int | None = None
    is_active: bool | None = None
    is_available: bool | None = None
    open_price: bool | None = Field(default=None, description=_OPEN_PRICE)
    sold_by_weight: bool | None = Field(default=None, description=_SOLD_BY_WEIGHT)
    min_weight_kg: Qty | None = _min_kg()
    min_price: PositiveCents | None = Field(default=None, description=_MIN_PRICE)
    target_food_cost_pct: Pct | None = _target("the dish")
    version: int | None = None

    _check_target = field_validator("target_food_cost_pct")(_percent)
    _check_description = field_validator("description")(_description)
    _check_allergens = field_validator("allergens")(_allergens)


class IngredientEffect(Model):
    """What choosing a modifier does to the recipe: '+30 ml of oat milk', '-1 tortilla'."""

    ingredient_id: UUID
    qty_delta: Qty = Field(description="In the ingredient's base unit; negative removes.")


_OPTION_STATION = (
    'Since v0.171.0 (#1725, proposed, recommended default "combo-por-estacion"): where this '
    "option's part of the dish is made ('Sale por: Barra'), so each part of a combo goes to its "
    "own station: the drink of a kids' combo to Barra, its dish to Cocina. Null: the item's own "
    "station, as before. A station belongs to one location: the POS snapshot sends it only to "
    "the devices of that location (null to the others, so the option goes with the item there). "
    "The price is the item's and the option's as before: a part has no price of its own."
)


class ModifierOption(Model):
    id: UUID
    name: Name
    price_delta: Cents = 0
    sort_order: int = 0
    is_active: bool = True
    ingredient_effects: list[IngredientEffect] = Field(
        default=[],
        description=(
            "Recipe quantities are costing data: `[]` for a caller without `costing.read` "
            "(user-token reads; the POS snapshot is a separate question)."
        ),
    )
    station_id: UUID | None = Field(default=None, description=_OPTION_STATION)


class ModifierOptionInput(Model):
    id: UUID | None = Field(default=None, description="Omit to create a new option.")
    name: Name
    price_delta: Cents = 0
    sort_order: int = 0
    is_active: bool = True
    ingredient_effects: list[IngredientEffect] = []
    station_id: UUID | None = Field(
        default=None,
        description=f"{_OPTION_STATION} One of the tenant's stations, else `422 options`; "
        "null or left out: the item's station.",
    )


class ModifierGroup(Model):
    id: UUID
    name: Name
    min_select: int = Field(default=0, ge=0, description="1 or more makes the group required.")
    max_select: int = Field(default=1, ge=1)
    options: list[ModifierOption]
    is_active: bool = True
    version: int


class ModifierGroupCreate(Model):
    name: Name
    min_select: int = Field(default=0, ge=0)
    max_select: int = Field(default=1, ge=1)
    options: list[ModifierOptionInput] = Field(min_length=1)


class ModifierGroupUpdate(Model):
    name: Name | None = None
    min_select: int | None = Field(default=None, ge=0)
    max_select: int | None = Field(default=None, ge=1)
    options: list[ModifierOptionInput] | None = Field(
        default=None, description="The full list. An existing option left out is deactivated."
    )
    is_active: bool | None = None
    version: int | None = None


class Area(Model):
    id: UUID
    location_id: UUID
    name: Name
    sort_order: int = 0
    is_active: bool = True
    version: int


class AreaCreate(Model):
    location_id: UUID
    name: Name
    sort_order: int = 0


class AreaUpdate(Model):
    name: Name | None = None
    sort_order: int | None = None
    is_active: bool | None = None
    version: int | None = None


HOLD_NAME_MAX = 24
"""#1923: the most characters of the name a table is held for ("García"): a short name, never a
phone number or a note."""
HOLD_TIME_PATTERN = r"^([01][0-9]|2[0-3]):[0-5][0-9]$"
"""#1923: "21:00", the hour a table is held for, in the location's own time (24 hours)."""


class TableHold(Model):
    """#1923 (proposed, recommended default "apartar-mesa"): a free table kept for a
    reservation ("Apartada 21:00 · García"). A fact with its own clock (contract section 5.22)."""

    held: bool = Field(description="True: Apartada. False: the hold was taken off (or seated).")
    held_for: str | None = Field(
        default=None,
        pattern=HOLD_TIME_PATTERN,
        description='The hour it is kept for, "21:00", in the location\'s time; null: no hour.',
    )
    name: str | None = Field(
        default=None,
        min_length=1,
        max_length=HOLD_NAME_MAX,
        description="Who it is kept for, a short name; null: none. Personal data: never logged "
        "or written to the audit trail.",
    )
    changed_at: AwareDatetime = Field(description="The fact's own clock: the latest one wins.")
    by: UUID | None = Field(default=None, description="Who changed it last.")


class TableService(Model):
    """#1923 (proposed): a table out of use ("Fuera de servicio": a broken chair). Its own
    fact with its own clock, apart from the hold, so who may change it never depends on the hold."""

    out_of_service: bool = Field(description="True: Fuera de servicio. False: back in service.")
    changed_at: AwareDatetime = Field(description="The fact's own clock: the latest one wins.")
    by: UUID | None = Field(default=None, description="Who changed it last.")


class Table(Model):
    id: UUID
    area_id: UUID
    label: str = Field(min_length=1, max_length=20, examples=["12"])
    seats: int | None = Field(default=None, ge=1)
    sort_order: int = 0
    is_active: bool = True
    version: int
    hold: TableHold | None = Field(
        default=None,
        description="Since #1923 (proposed): the table's hold, kept with its clock also "
        "once taken off; null: never held. Only a POS device sets it (`PUT "
        "/v1/pos/tables/{table_id}/marks`).",
    )
    service: TableService | None = Field(
        default=None,
        description="Since #1923 (proposed): whether the table is out of service, with "
        "its clock; null: never marked (in service).",
    )


class TableCreate(Model):
    area_id: UUID
    label: str = Field(min_length=1, max_length=20)
    seats: int | None = Field(default=None, ge=1)
    sort_order: int = 0


class TableUpdate(Model):
    area_id: UUID | None = None
    label: str | None = Field(default=None, min_length=1, max_length=20)
    seats: int | None = Field(default=None, ge=1)
    sort_order: int | None = None
    is_active: bool | None = None
    version: int | None = None


class StationKind(StrEnum):
    kitchen = "kitchen"
    bar = "bar"
    other = "other"


class Station(Model):
    """Where tickets are prepared. The printer behind it is configured on each device."""

    id: UUID
    location_id: UUID
    name: Name
    kind: StationKind
    is_active: bool = True
    receives_on_screen: bool = Field(
        default=False,
        description='TM-2116 (proposed, recommended default "recibe-en-pantalla"): the station '
        'reads its tickets on a Cocina screen ("Recibe en pantalla"). A send to it with no '
        "printer on the tablet counts as reached while a Cocina screen showing this station was "
        "seen by the server less than 2 minutes ago (`PullResponse.station_screens`, server "
        "time) and the tablet is online; otherwise the waiter keeps #1130's warning. Off by "
        "default. Changed with `PATCH /v1/stations/{id}`, which needs `catalog.write`.",
    )
    version: int


class StationCreate(Model):
    location_id: UUID
    name: Name
    kind: StationKind = StationKind.kitchen


class StationUpdate(Model):
    name: Name | None = None
    kind: StationKind | None = None
    is_active: bool | None = None
    receives_on_screen: bool | None = Field(
        default=None, description='TM-2116: "Recibe en pantalla" on or off.'
    )
    version: int | None = None
