"""TM-186: ingredients and recipes from a spreadsheet (docs/tamal/03-api-contract.md; the file is
`ingestion/inventory_sheet.py`, the writes are `migrations/20261224200000_ingredient_import.sql`).

- `GET /v1/ingredients/import/template` (`inventory.read`); `POST .../read` (the file) and
  `POST .../check` (the rows again) answer what is wrong and save nothing.
- `POST /v1/ingredients/import` runs the same `check` under the storeroom's lock and saves all of
  it in one call, or answers `422` with the problems and saves nothing. `DELETE .../{id}` undoes it.
- Names match as everywhere (`normalize_name`: case, accents and spaces do not count). An
  ingredient you already have keeps everything but its cost, and that only with `use_file_cost`.
- The writes need `inventory.write` on an account session over every location, as the ingredient
  and recipe routes do; `read` and `check` ask for the same, so nobody corrects rows in vain.
"""

from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, File, Response, UploadFile
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from mermia_api.ingestion import inventory_sheet as sheet
from mermia_api.ingestion.errors import MalformedReport, ReportError
from mermia_api.ingestion.parsers._recipe_units import (
    IMPLAUSIBLE_QTY,
    MAX_FRACTION_YIELD,
    MAX_QTY,
    QTY_PLACES,
    YIELD_PLACES,
    unit_of,
)
from mermia_api.ingestion.safe_text import MAX_TEXT, clean
from mermia_api.ingestion.xlsx import number
from mermia_contracts.keys import normalize_name
from tamal_contracts import inventory as inv
from tamal_contracts.common import BaseUnit, ErrorCode, ErrorDetail, ErrorResponse
from tamal_contracts.inventory import ImportProblemCode as Code
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError
from .files import MAX_BYTES, Capped
from .inventory import _RESPONSES, TAG, _refused, _run
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

IMPORT = "/ingredients/import"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
NOUN = "import"
USUAL = {"g": ("kg", 1000), "ml": ("L", 1000), "pza": ("pza", 1)}
"""What the app shows of each base unit, and how many base units it has."""
COST_ES = "Escribe un número, como 32.50."
QTY_ES = "Escribe un número, como 0.5."
MAX_NAME = 120  # the catalog's
MAX_COST = (
    1_000_000  # pesos per kg, L or pza; more is a typing error and can overflow a dish's cost
)

# What the catalog has ----------------------------------------------------------------------------


@dataclass(frozen=True)
class Known:
    id: UUID
    name: str
    base: str
    is_prepared: bool = False
    is_active: bool = True
    cost: Decimal | None = None
    has_recipe: bool = True
    """A prepared one says how it is made; without that no recipe can use it."""


@dataclass(frozen=True)
class Dish:
    id: UUID
    name: str
    lines: list[tuple[UUID, Decimal]] | None = None
    """Its recipe in effect, when it is one an import could have written; else None."""
    scheduled: bool = False
    """A later version already has a date."""
    has_recipe: bool = False
    """One in effect today, whatever it is."""


@dataclass(frozen=True)
class Catalog:
    ingredients: dict[str, list[Known]] = field(default_factory=dict)
    dishes: dict[str, list[Dish]] = field(default_factory=dict)


def _short(text: str) -> str:
    return clean(text, 40)  # as the app cuts a name inside a sentence


def _cents(cost: Decimal | None, base: str) -> Decimal | None:
    """A cost per base unit as the app shows it: per kg, L or pza, to the centavo."""
    if cost is None:
        return None
    return (cost * USUAL[base][1]).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _key(name: str) -> str:
    return normalize_name(name) or name.casefold()  # "魚" has no plain letters


# The dishes a recipe can be for: an extra is costed with the dish it goes on.
_MENU = """select id, name from public.menu_item
where tenant_id = %s and is_active and kind <> 'modifier' order by name, id"""
_INGREDIENTS = """
select i.id, i.name, i.base_unit::text, i.is_prepared, i.is_active,
  case when not i.is_prepared then (
    select p.unit_price_net from app.price_of_record(i.id, app.business_today()) p) end,
  not i.is_prepared or app.recipe_of_record(null, i.id, app.business_today()) is not null
from public.ingredient i where i.tenant_id = %s and i.id = any(%s)
"""
# The last version of each dish's recipe: its lines when it is confirmed, in effect, for one
# portion and without a yield of its own on a line, which is all an import writes.
_DISHES = """
select m.id, m.name,
  (select jsonb_agg(jsonb_build_array(coalesce(l.ingredient_id, sr.produces_ingredient_id),
                                      l.qty_base::text))
   from public.recipe_line l left join public.recipe sr on sr.id = l.sub_recipe_id
   where l.recipe_id = r.id
   having bool_and(l.yield_override_pct is null)),
  exists (select 1 from public.recipe f where f.menu_item_id = m.id and f.status = 'confirmed'
            and f.effective_from > app.business_today()),
  app.recipe_of_record(m.id, null, app.business_today()) is not null
from public.menu_item m
left join lateral (select * from public.recipe x where x.menu_item_id = m.id
                   order by x.recipe_version desc limit 1) r
  on r.status = 'confirmed' and r.yield_qty = 1 and r.effective_to is null
where m.tenant_id = %s and m.id = any(%s)
"""


def _catalog(s: Session, draft: inv.ImportDraft) -> Catalog:
    """What the draft names, in four queries whatever its size."""
    tenant = s.caller.tenant_id
    named = {_key(clean(r.name, MAX_TEXT)) for r in draft.ingredients}
    named |= {_key(clean(r.ingredient, MAX_TEXT)) for r in draft.recipes}
    plates = {_key(clean(r.dish, MAX_TEXT)) for r in draft.recipes}
    found = Catalog()

    def ids(sql: str, wanted: set[str]) -> dict[UUID, str]:
        rows = s.conn.execute(sql, (tenant,)).fetchall()
        return {r[0]: key for r in rows if (key := _key(clean(r[1], MAX_TEXT))) in wanted}

    names = ids("select id, name from public.ingredient where tenant_id = %s", named)
    for r in s.conn.execute(_INGREDIENTS, (tenant, list(names))).fetchall():
        found.ingredients.setdefault(names[r[0]], []).append(Known(*r))
    menu = ids(_MENU, plates)
    for r in s.conn.execute(_DISHES, (tenant, list(menu))).fetchall():
        lines = None if r[2] is None else sorted((UUID(i), Decimal(q)) for i, q in r[2])
        found.dishes.setdefault(menu[r[0]], []).append(Dish(r[0], r[1], lines, r[3], r[4]))
    return found


# The check ---------------------------------------------------------------------------------------


@dataclass
class _Check:
    """What is wrong in a draft and, for what is right, the document `app.import_ingredients`
    takes. No database: `catalog` is what it had."""

    catalog: Catalog
    problems: list[inv.ImportProblem] = field(default_factory=list)
    existing: list[inv.ImportExisting] = field(default_factory=list)
    new: list[dict[str, Any]] = field(default_factory=list)
    costs: list[dict[str, Any]] = field(default_factory=list)
    recipes: list[dict[str, Any]] = field(default_factory=list)
    replaced: list[str] = field(default_factory=list)
    of_sheet: dict[str, tuple[dict[str, Any], str | None]] = field(default_factory=dict)
    """The new ingredients by name: how a recipe line says it, and its base unit if it is known."""

    def _bad(
        self, kind: inv.ImportSheet, row: int, name: str, code: Code, value: str, es: str
    ) -> None:
        self.problems.append(
            inv.ImportProblem(
                sheet=kind, row=row, field=name, code=code, value=value, message_es=es
            )
        )

    def _unit(
        self, kind: inv.ImportSheet, row: int, value: str, base: str | None, name: str
    ) -> tuple[str, Decimal] | None:
        """(base unit, base units in one) of a unit; it measures what `base` does, if given."""
        choose = "Elige kg, L o pza." if kind == "ingredients" else "Elige g, ml, kg, L o pza."
        if not value.strip():
            self._bad(kind, row, "unit", Code.missing, value, f"Falta cómo se mide. {choose}")
            return None
        unit = unit_of(value)
        if unit is None:
            self._bad(
                kind,
                row,
                "unit",
                Code.unknown_unit,
                value,
                f"“{_short(value)}” no se puede usar. {choose}",
            )
        elif base is not None and unit[0] != base:
            self._bad(
                kind,
                row,
                "unit",
                Code.other_unit,
                value,
                f"{_short(name)} se mide en {USUAL[base][0]}. Usa la misma medida.",
            )
        else:
            return unit
        return None

    def _number(
        self, kind: inv.ImportSheet, row: int, name: str, value: str, es: str, around: str = ""
    ) -> Decimal | None:
        """The number written, with `around` ("$", "%") taken off; `es` is what it is not."""
        try:
            return number(value.strip().strip(around + " "), "")
        except MalformedReport:
            self._bad(
                kind,
                row,
                name,
                Code.not_a_number,
                value,
                f"“{_short(value)}” no es {es}",
            )
            return None

    # Insumos

    def _cost(self, row: inv.IngredientImportRow, unit: tuple[str, Decimal] | None) -> Any:
        """The row's cost per base unit."""
        cost = self._number(
            inv.ImportSheet.ingredients, row.row, "cost", row.cost, f"un costo. {COST_ES}", "$"
        )
        if cost is None or unit is None:
            return None
        per_base = (cost / unit[1]).quantize(QTY_PLACES, rounding=ROUND_HALF_UP)
        if per_base * USUAL[unit[0]][1] > MAX_COST:
            self._bad(
                inv.ImportSheet.ingredients,
                row.row,
                "cost",
                Code.out_of_range,
                row.cost,
                f"“{_short(row.cost)}” es mucho para un costo. Revisa el número.",
            )
            return None
        if per_base > 0:
            return per_base
        self._bad(
            inv.ImportSheet.ingredients,
            row.row,
            "cost",
            Code.out_of_range,
            row.cost,
            f"“{_short(row.cost)}” no es un costo. {COST_ES}",
        )
        return None

    def ingredient(self, row: inv.IngredientImportRow, seen: dict[str, int]) -> None:
        def bad(name: str, code: Code, value: str, es: str) -> None:
            self._bad(inv.ImportSheet.ingredients, row.row, name, code, value, es)

        name = clean(row.name, MAX_TEXT)
        key = _key(name)
        if not name:
            bad("name", Code.missing, row.name, "Falta el nombre.")
        elif len(name) > MAX_NAME:
            bad(
                "name",
                Code.out_of_range,
                row.name,
                f"El nombre es muy largo. Usa {MAX_NAME} letras o menos.",
            )
        elif key in seen:
            bad(
                "name",
                Code.repeated,
                row.name,
                f"Está repetido: ya viene en la fila {seen[key]}.",
            )
            return
        else:
            seen[key] = row.row
            known = self.catalog.ingredients.get(key, [])
            active = [k for k in known if k.is_active]
            if len(active) > 1:
                bad(
                    "name",
                    Code.unknown_ingredient,
                    row.name,
                    f"Tienes {len(active)} insumos que se llaman {_short(name)}. "
                    "Cambia el nombre de uno.",
                )
                return
            if active:
                self._known(row, active[0])
                return
            if known:
                bad(
                    "name",
                    Code.not_allowed,
                    row.name,
                    f"{_short(name)} está archivado. Actívalo o usa otro nombre.",
                )
                return
        self._new(row, name)

    def _known(self, row: inv.IngredientImportRow, known: Known) -> None:
        """An ingredient you already have: only the cost of its row counts."""
        if not row.cost.strip():
            return
        if known.is_prepared:
            self._bad(
                inv.ImportSheet.ingredients,
                row.row,
                "cost",
                Code.not_allowed,
                row.cost,
                f"{_short(known.name)} es una preparación. "
                "Su costo sale de su receta: déjalo vacío.",
            )
            return
        unit = self._unit(inv.ImportSheet.ingredients, row.row, row.unit, known.base, known.name)
        cost = self._cost(row, unit)
        if cost is None or cost == known.cost:
            return
        if _cents(cost, known.base) != _cents(known.cost, known.base):  # else both read the same
            self.existing.append(
                inv.ImportExisting(
                    row=row.row,
                    ingredient_id=known.id,
                    name=known.name,
                    base_unit=BaseUnit(known.base),
                    current_cost=known.cost,
                    file_cost=cost,
                )
            )
        if row.use_file_cost:
            self.costs.append({"ingredient_id": str(known.id), "unit_cost": str(cost)})

    def _new(self, row: inv.IngredientImportRow, name: str) -> None:
        kind = inv.ImportSheet.ingredients
        unit = self._unit(kind, row.row, row.unit, None, name)
        cost = min_qty = None
        if row.cost.strip():
            cost = self._cost(row, unit)
        else:
            self._bad(kind, row.row, "cost", Code.missing, row.cost, f"Falta el costo. {COST_ES}")
        if row.min_qty.strip():
            least_es = "una cantidad. Escribe un número o déjalo vacío."
            least = self._number(kind, row.row, "min_qty", row.min_qty, least_es)
            if least is not None and unit is not None:
                min_qty = (least * unit[1]).quantize(QTY_PLACES, rounding=ROUND_HALF_UP)
                if not 0 <= min_qty < MAX_QTY:
                    self._bad(
                        kind,
                        row.row,
                        "min_qty",
                        Code.out_of_range,
                        row.min_qty,
                        f"“{_short(row.min_qty)}” no es {least_es}",
                    )
        yield_pct: Decimal | None = Decimal(100)
        if row.yield_pct.strip():
            yield_es = "un rendimiento. Escribe el porcentaje, como 90, o déjalo vacío."
            yield_pct = self._number(kind, row.row, "yield_pct", row.yield_pct, yield_es, "%")
            if yield_pct is not None and not MAX_FRACTION_YIELD < yield_pct <= 100:
                self._bad(
                    kind,
                    row.row,
                    "yield_pct",
                    Code.out_of_range,
                    row.yield_pct,
                    f"“{_short(row.yield_pct)}” no es {yield_es}",
                )
        if name:
            self.of_sheet[_key(name)] = ({"new": len(self.new) + 1}, unit and unit[0])
        # with a problem anywhere the document is not used, so a half-filled one does no harm
        self.new.append(
            {
                "name": name,
                "base_unit": unit and unit[0],
                "unit_cost": cost and str(cost),
                "yield_pct": yield_pct and str(yield_pct.quantize(YIELD_PLACES)),
                "min_qty": None if min_qty is None else str(min_qty),
            }
        )

    # Recetas

    def recipe_rows(self, rows: Sequence[inv.RecipeImportRow]) -> None:
        dishes: dict[UUID, tuple[Dish, list[dict[str, Any]], list[tuple[UUID, Decimal]]]] = {}
        seen: dict[tuple[str, str], int] = {}
        for row in rows:
            dish = self._dish(row)
            line = self._line(row, seen)
            if dish is not None and line is not None:
                _, lines, same = dishes.setdefault(dish.id, (dish, [], []))
                lines.append(line[0])
                if line[1] is not None:
                    same.append(line[1])
        for dish, lines, same in dishes.values():
            if dish.lines != sorted(same) or len(same) != len(lines):  # else it has that one
                self.recipes.append({"target_id": str(dish.id), "lines": lines})
                if dish.has_recipe:
                    self.replaced.append(dish.name)

    def _dish(self, row: inv.RecipeImportRow) -> Dish | None:
        def bad(code: Code, es: str) -> None:
            self._bad(inv.ImportSheet.recipes, row.row, "dish", code, row.dish, es)

        name = clean(row.dish, MAX_TEXT)
        found = self.catalog.dishes.get(_key(name), [])
        if not name:
            bad(Code.missing, "Falta el platillo.")
        elif not found:
            bad(Code.unknown_dish, f"{_short(name)} no está en tu menú. Elige un platillo.")
        elif len(found) > 1:
            bad(
                Code.unknown_dish,
                f"Tienes {len(found)} platillos que se llaman {_short(name)}. "
                "Cambia el nombre de uno.",
            )
        elif found[0].scheduled:
            bad(
                Code.not_allowed,
                f"{_short(name)} ya tiene una receta programada. Cámbiala en Recetas.",
            )
        else:
            return found[0]
        return None

    def _line(
        self, row: inv.RecipeImportRow, seen: dict[tuple[str, str], int]
    ) -> tuple[dict[str, Any], tuple[UUID, Decimal] | None] | None:
        """The line as the document says it and, for an ingredient you already have, what a recipe
        already saved would hold."""
        kind = inv.ImportSheet.recipes

        def bad(name: str, code: Code, value: str, es: str) -> None:
            self._bad(kind, row.row, name, code, value, es)

        name = clean(row.ingredient, MAX_TEXT)
        key = _key(name)
        pair = (_key(clean(row.dish, MAX_TEXT)), key)
        active = [k for k in self.catalog.ingredients.get(key, []) if k.is_active]
        known = active[0] if len(active) == 1 else None
        ref: dict[str, Any] | None = None
        base: str | None = None
        if not name:
            bad("ingredient", Code.missing, row.ingredient, "Falta el insumo.")
        elif pair[0] and pair in seen:
            bad(
                "ingredient",
                Code.repeated,
                row.ingredient,
                f"Está repetido: ya viene en la fila {seen[pair]}.",
            )
        elif len(active) > 1:
            bad(
                "ingredient",
                Code.unknown_ingredient,
                row.ingredient,
                f"Tienes {len(active)} insumos que se llaman {_short(name)}. "
                "Cambia el nombre de uno.",
            )
        elif known is not None:
            if known.has_recipe:
                ref, base = {"ingredient_id": str(known.id)}, known.base
            else:
                bad(
                    "ingredient",
                    Code.not_allowed,
                    row.ingredient,
                    f"{_short(name)} es una preparación sin receta. Escríbela primero.",
                )
        elif key in self.catalog.ingredients:
            bad(
                "ingredient",
                Code.not_allowed,
                row.ingredient,
                f"{_short(name)} está archivado. Actívalo o usa otro.",
            )
        elif key in self.of_sheet:
            ref, base = self.of_sheet[key]
        else:
            bad(
                "ingredient",
                Code.unknown_ingredient,
                row.ingredient,
                f"{_short(name)} no está en tus insumos. Agrégalo o elige otro.",
            )
        if name:
            seen.setdefault(pair, row.row)

        unit = self._unit(kind, row.row, row.unit, base, name)
        if not row.qty.strip():
            bad("qty", Code.missing, row.qty, f"Falta la cantidad. {QTY_ES}")
            return None
        qty = self._number(kind, row.row, "qty", row.qty, f"una cantidad. {QTY_ES}")
        if qty is None:
            return None
        if qty <= 0:
            bad(
                "qty",
                Code.out_of_range,
                row.qty,
                f"“{_short(row.qty)}” no es una cantidad. {QTY_ES}",
            )
            return None
        if unit is None:
            return None
        in_base = (qty * unit[1]).quantize(QTY_PLACES, rounding=ROUND_HALF_UP)
        if not 0 < in_base < IMPLAUSIBLE_QTY[unit[0]]:
            bad(
                "qty",
                Code.out_of_range,
                row.qty,
                f"{_short(row.qty)} {_short(row.unit)} no parece de una porción. "
                "Revisa la cantidad.",
            )
            return None
        if ref is None:
            return None
        written = {("g", 1000): "kg", ("ml", 1000): "l"}.get((unit[0], int(unit[1])), unit[0])
        line = {**ref, "qty": str(qty), "unit": written}
        return line, None if known is None else (known.id, in_base)


def check(draft: inv.ImportDraft, catalog: Catalog) -> tuple[inv.ImportCheck, _Check]:
    found = _Check(catalog)
    seen: dict[str, int] = {}
    for row in draft.ingredients:
        found.ingredient(row, seen)
    found.recipe_rows(draft.recipes)
    return (
        inv.ImportCheck(
            draft=draft,
            problems=found.problems,
            existing=found.existing,
            new_ingredients=len(found.new),
            changed_ingredients=len(found.costs),
            recipes=len(found.recipes),
            replaced_recipes=found.replaced,
        ),
        found,
    )


def _checked(
    s: Session, draft: inv.ImportDraft, *, lock: bool = False
) -> tuple[inv.ImportCheck, _Check]:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, NOUN, None)
    _run(
        s, NOUN, None, "", lambda: s.conn.execute("select app.ingredient_import_guard(%s)", (lock,))
    )
    return check(draft, _catalog(s, draft))


# The routes --------------------------------------------------------------------------------------


def _file_refused(message_es: str, message: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, message_es)


def _too_big() -> ApiError:
    return _file_refused(
        "El archivo pesa más de 5 MB. Usa la plantilla sin imágenes.", "The file is over 5 MiB."
    )


class _Upload(Capped):
    refusal = staticmethod(_too_big)


router = APIRouter()
upload = APIRouter(route_class=_Upload)


@router.get(
    f"{IMPORT}/template",
    tags=[TAG],
    summary="The spreadsheet to fill",
    description='An .xlsx with the sheets "Insumos" and "Recetas" and the allowed units.',
    response_class=Response,
    responses={200: {"content": {XLSX: {"schema": {"type": "string", "format": "binary"}}}}},
    **perm(P.inventory_read),
)
def get_import_template(s: UserSession) -> Response:
    s.require(P.inventory_read)
    rows = s.conn.execute(_MENU, (s.caller.tenant_id,)).fetchall()
    names = list(dict.fromkeys(r[1] for r in rows))
    return Response(
        sheet.template(names),
        media_type=XLSX,
        headers={"Content-Disposition": 'attachment; filename="plantilla-tamal.xlsx"'},
    )


@upload.post(
    f"{IMPORT}/read",
    tags=[TAG],
    summary="Read a filled spreadsheet",
    description="Answers its rows and what is wrong in them. Saves nothing, the file included.",
    responses={422: {"model": ErrorResponse, "description": "Not the template, or too big."}},
    **perm(P.inventory_write),
)
def read_import(
    s: UserSession, file: Annotated[UploadFile, File(description="The .xlsx.")]
) -> inv.ImportCheck:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, NOUN, None)
    data = file.file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise _too_big()
    try:
        draft = sheet.read(data)
    except ReportError as e:
        raise _file_refused(e.message_es, f"The file was not read: {e.code}.") from None
    return _checked(s, draft)[0]


@router.post(
    f"{IMPORT}/check",
    tags=[TAG],
    summary="Check corrected rows",
    description="The same check as the save. Saves nothing.",
    **perm(P.inventory_write),
)
def check_import(body: inv.ImportDraft, s: UserSession) -> inv.ImportCheck:
    return _checked(s, body)[0]


@router.post(
    IMPORT,
    tags=[TAG],
    status_code=201,
    summary="Import ingredients and recipes",
    description="All or nothing: with a problem left, nothing is saved (`422`).",
    response_model=inv.ImportResult,
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    **perm(P.inventory_write),
)
def create_import(
    body: inv.ImportCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    def save() -> inv.ImportResult:
        answer, found = _checked(s, body.draft, lock=True)
        if not body.draft.ingredients and not body.draft.recipes:
            raise _file_refused("No hay nada que importar.", "The draft has no rows.")
        if answer.problems:
            n = len(answer.problems)
            raise ApiError(
                422,
                ErrorCode.validation_error,
                "The rows have problems; nothing was saved.",
                f"{'Falta' if n == 1 else 'Faltan'} {n} {'dato' if n == 1 else 'datos'} por "
                "corregir. No se guardó nada.",
                details=[
                    ErrorDetail(field=f"{p.sheet.value}[{p.row}].{p.field}", message=p.message_es)
                    for p in answer.problems
                ],
            )
        for new in found.new:
            least = {"location_id": str(body.location_id), "min_qty": new.pop("min_qty")}
            new["levels"] = [least] if least["min_qty"] else []
        doc = {
            "location_id": str(body.location_id),
            "ingredients": found.new,
            "costs": found.costs,
            "recipes": found.recipes,
        }
        row = _run(
            s,
            NOUN,
            None,
            "",
            lambda: s.conn.execute(
                "select app.import_ingredients(%s, %s)", (Jsonb(doc), s.request_id)
            ).fetchone(),
        )
        return inv.ImportResult(
            id=row[0],
            new_ingredients=answer.new_ingredients,
            changed_ingredients=answer.changed_ingredients,
            recipes=answer.recipes,
        )

    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, NOUN, None)
    return idempotent(s, idempotency_key, "POST /v1/ingredients/import", body, save)


@router.delete(
    f"{IMPORT}/{{id}}",
    tags=[TAG],
    status_code=204,
    summary="Undo an import",
    description="Takes back what it created and the costs it changed. `409` once something of it "
    "was used (stock, a sale, a recipe made or edited later).",
    responses={404: _RESPONSES[404], 409: _RESPONSES[409]},
    **perm(P.inventory_write),
)
def undo_import(id: UUID, s: UserSession) -> Response:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, NOUN, id)
    _run(
        s,
        NOUN,
        id,
        "",
        lambda: s.conn.execute("select app.undo_ingredient_import(%s, %s)", (id, s.request_id)),
    )
    return Response(status_code=204)
