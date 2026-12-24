"""What a supplier's invoice line probably is (TM-202): an ingredient, an expense, or something to
ask. Nothing here is saved without a person.

- What an earlier invoice of the supplier taught (`ingredient_alias`) is `matched`: an ingredient,
  or an expense category. The latest text wins; texts are compared by `normalize_name`.
- Else the one ingredient with that very name is `matched` when its quantity needs no asking.
  Without a quantity, or when only its whole name is in the text, it is `suggested`.
- A cleaning product is `unmatched` with the tenant's own "Limpieza" preselected. Two ingredients
  that fit equally well are nobody's.
- Only an active, not prepared ingredient. An archived one is asked again.
- What one invoiced unit holds: the pack learned for its ClaveUnidad, a kilo or a liter, the
  ingredient's own units ("caja"), a pack written in the text ("10K", "C/24"), one
  piece. Else it is asked.
"""

import re
from collections.abc import Collection, Mapping
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

import psycopg

from mermia_api.ingestion.cfdi_units import (
    MEASURE_CODES,
    MEASURES,
    SAT_UNITS,
    Pack,
    UnitHeld,
    base_per_unit,
)
from mermia_api.ingestion.price_match import Catalog, Ingredient, load_catalog
from mermia_contracts.keys import normalize_name

UNIT_NAMES = {
    **SAT_UNITS, "XBX": "caja", "XCT": "caja", "XPK": "paquete", "XBG": "bolsa", "XSA": "saco",
    "E48": "servicio",
}  # fmt: skip
"""The SAT's ClaveUnidad as a person says it; any other is "unidad"."""
PLACES = Decimal("0.000001")
MAX_BASE = Decimal(10) ** 12  # purchase_line.qty_base is numeric(18, 6)

CLEANING = "limpieza"
CLEANING_WORDS = (
    "cloro", "blanqueador", "detergente", "jabon", "desinfectante", "desengrasante",
    "limpiador", "sanitizante", "escoba", "trapeador", "jerga",
)  # fmt: skip
_SMALL = frozenset({"de", "del", "la", "el", "las", "los", "en", "con", "para", "y", "a", "al"})

_MEASURE = re.compile(
    r"(?<![a-z0-9.,/])(\d+(?:\.\d+)?)\s*(kgs?|k|kilos?|grs?|g|gramos?|lts?|l|litros?|ml)(?![a-z0-9])"
)
_COUNT = re.compile(
    r"(?<![a-z0-9])c/\s*(\d+)(?![a-z0-9.,/])"
    r"|(?<![a-z0-9.,/])(\d+)\s*(?:pzas?|pzs?|piezas?)(?![a-z0-9])"
)
_COMBINED = re.compile(r"\d\s*[x/*]\s*\d")  # "6x2 kg", "1/2 kg": read by a person


@dataclass(frozen=True)
class Alias:
    ingredient_id: UUID | None
    category_id: UUID | None
    pack: Pack | None = None


@dataclass(frozen=True)
class Known:
    """What the tenant has, read once per invoice."""

    catalog: Catalog
    buyable: Collection[UUID] = ()
    aliases: Mapping[str, Alias] = field(default_factory=dict)
    categories: Mapping[UUID, str] = field(default_factory=dict)
    """The active expense categories; none for a caller who cannot save an expense."""


@dataclass(frozen=True)
class Suggestion:
    match: str
    ingredient_id: UUID | None = None
    qty_base: Decimal | None = None
    category_id: UUID | None = None


def _key(text: str) -> str:
    return normalize_name(text) or text.casefold()  # "魚" has no plain letters


def _words(text: str) -> set[str]:
    """The words that count, singular and plural alike."""
    words = set(re.findall(r"[a-z0-9]+", normalize_name(text))) - _SMALL
    return {w.removesuffix("s").removesuffix("e") if len(w) > 3 else w for w in words}


_CLEANING_STEMS = _words(" ".join(CLEANING_WORDS))


def load(
    conn: psycopg.Connection[Any], tenant_id: UUID, supplier_id: UUID | None, *, expenses: bool
) -> Known:
    buyable = conn.execute(
        "select id from public.ingredient where tenant_id = %s and is_active and not is_prepared",
        (tenant_id,),
    ).fetchall()
    taught = conn.execute(
        """select source_text, ingredient_id, expense_category_id, pack_qty, pack_unit, unit_code
           from public.ingredient_alias where tenant_id = %s and supplier_id = %s
           order by updated_at, id""",
        (tenant_id, supplier_id),
    ).fetchall()
    categories = conn.execute(
        "select id, name from public.expense_category where tenant_id = %s and is_active and %s",
        (tenant_id, expenses),
    ).fetchall()
    return Known(
        catalog=load_catalog(conn, tenant_id, None),
        buyable=frozenset(r[0] for r in buyable),
        aliases={
            _key(text): Alias(ingredient, category, Pack(qty, of, code) if qty and of else None)
            for text, ingredient, category, qty, of, code in taught
        },
        categories={r[0]: r[1] for r in categories},
    )


def pack_in_text(text: str, base_unit: str) -> Decimal | None:
    """Base units in a pack the text says once and plainly; None = it does not."""
    plain = normalize_name(text)
    if _COMBINED.search(plain):
        return None
    measures = {(Decimal(n), {"k": "kg", "g": "g", "l": "l", "m": "ml"}[u[0]])
                for n, u in _MEASURE.findall(plain)}  # fmt: skip
    counts = {Decimal(a or b) for a, b in _COUNT.findall(plain)}
    if base_unit == "pza":
        return counts.pop() if len(counts) == 1 else None
    if counts or len(measures) != 1:  # "C/12 340 g": of one can, or of the box?
        return None
    n, unit = measures.pop()
    kind, size = MEASURES[unit]
    return n * size if kind == base_unit else None


def per_unit(
    code: str, text: str, ingredient: Ingredient, alias: Alias | None, catalog: Catalog
) -> Decimal | None:
    """Base units of the ingredient in one invoiced unit; None = it has to be asked."""
    name, base = UNIT_NAMES.get(code, "unidad"), ingredient.base_unit
    # several codes are "unidad" to a person: a pack is only of the very code it was taught with
    learned = alias.pack if alias and alias.pack and alias.pack.clave == code else None
    if learned is not None and learned.unit == base:
        return learned.qty
    conversions = catalog.conversions(ingredient.id)
    if learned is not None or code in MEASURE_CODES:
        try:
            return base_per_unit(code, base, learned, conversions)
        except UnitHeld:
            return None
    own = {
        _key(unit): factor
        for unit, to, factor in catalog.tenant_conversions
        + catalog.own_conversions.get(ingredient.id, [])
        if to == base
    }
    found = (own.get(name) if code in UNIT_NAMES else None) or pack_in_text(text, base)
    if found is None and code in SAT_UNITS:
        try:
            return base_per_unit(code, base, None, conversions)
        except UnitHeld:
            return None
    return found


def _named_in(text: str, known: Known) -> Ingredient | None:
    """The ingredient whose whole name is in the text, the longest one."""
    said = _words(text)
    fits = [
        (len(words), i)
        for i in known.catalog.by_id.values()
        if i.id in known.buyable and (words := _words(i.name)) and words <= said
    ]
    most = max((n for n, _ in fits), default=0)
    best = [i for n, i in fits if n == most]
    return best[0] if len(best) == 1 else None


def suggest(text: str, code: str, qty: Decimal, known: Known) -> Suggestion:
    code = code.strip().upper()
    alias = known.aliases.get(_key(text))
    if alias and alias.category_id in known.categories:
        return Suggestion("matched", category_id=alias.category_id)
    match, ingredient, named = "suggested", None, list[Ingredient]()
    if alias and alias.ingredient_id in known.buyable and alias.ingredient_id is not None:
        match, ingredient = "matched", known.catalog.by_id[alias.ingredient_id]
    else:
        alias = None
        named = [i for i in known.catalog.by_name.get(_key(text), []) if i.id in known.buyable]
        if len(named) > 1:
            return Suggestion("unmatched")
        ingredient = named[0] if named else None
        if ingredient is None and _words(text) & _CLEANING_STEMS:
            for id, name in known.categories.items():
                if _key(name) == CLEANING:
                    return Suggestion("unmatched", category_id=id)
        if ingredient is None:
            ingredient = _named_in(text, known)
    if ingredient is None:
        return Suggestion("unmatched")
    holds = per_unit(code, text, ingredient, alias, known.catalog)
    base = None if holds is None else (qty * holds).quantize(PLACES, ROUND_HALF_UP)
    if base is not None and not 0 < base < MAX_BASE:
        base = None
    if named and base is not None and _key(text) not in known.aliases:  # taught otherwise: a person
        match = "matched"
    return Suggestion(match, ingredient.id, base)
