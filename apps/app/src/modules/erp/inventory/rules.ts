import {
  type BaseUnit,
  centavos,
  type Centavos,
  decimal,
  type DecimalString,
  type DishCost,
  type Ingredient,
  type Recipe,
  type RecipeLine,
  type StockItem,
  type StockLevel,
  type VarianceLine,
} from '@tamal/api-client';
import { pesos } from '../costing/costing';
import { businessDay, ZONE } from '../finance/businessDay';

/**
 * The rules of Inventario, with no screen in them. Quantities, costs and percentages are decimal
 * strings on the wire: here they are whole millionths (`bigint`), never floats.
 */

export const ONE = 1_000_000n;
const DECIMAL = /^(-?)(\d*)\.?(\d*)$/;

/** A decimal text (from the wire, or as typed: "5.", ".5") as millionths; null when it is not one. */
export function micro(text: string | null | undefined): bigint | null {
  const m = DECIMAL.exec(text ?? '');
  const whole = m?.[2] ?? '';
  const frac = m?.[3] ?? '';
  if (m === null || (whole === '' && frac === '') || frac.length > 6) return null;
  const value = BigInt(whole || '0') * ONE + BigInt(frac.padEnd(6, '0'));
  return m[1] === '-' ? -value : value;
}

/** Millionths as the wire's decimal string: "0.089". */
export function wire(value: bigint): DecimalString {
  const size = value < 0n ? -value : value;
  const frac = (size % ONE).toString().padStart(6, '0').replace(/0+$/, '');
  const text = `${(size / ONE).toString()}${frac === '' ? '' : `.${frac}`}`;
  return decimal(value < 0n ? `-${text}` : text);
}

/** Half away from zero; `by` is positive. */
export function divide(value: bigint, by: bigint): bigint {
  const size = value < 0n ? -value : value;
  const out = (2n * size + by) / (2n * by);
  return value < 0n ? -out : out;
}

/* ---- units ---- */

/** The unit a person buys and counts in: kg, L or pza. */
export const big = (unit: BaseUnit): string => ({ g: 'kg', ml: 'L', pza: 'pza' })[unit];
export const per = (unit: BaseUnit): bigint => (unit === 'pza' ? 1n : 1000n);
export const unitsOf = (unit: BaseUnit): string[] => (unit === 'pza' ? ['pza'] : [big(unit), unit]);
/** What says how much of it there is: its measure and its packs. */
export type Bought = Pick<Ingredient, 'base_unit' | 'purchase_units'>;
/** Those, and what it is bought by: "caja". */
export const boughtBy = (ingredient: Bought): string[] => [
  ...new Set([
    ...unitsOf(ingredient.base_unit),
    ...(ingredient.purchase_units ?? []).map((u) => shownUnit(u.name)),
  ]),
];
/** The wire writes the litre "l"; people read "L". */
export const wireUnit = (unit: string): string => (unit === 'L' ? 'l' : unit);
export const shownUnit = (unit: string): string => (unit === 'l' ? 'L' : unit);

/** Base units in one `unit` of this ingredient, in millionths; null when it does not have it. */
function factor(ingredient: Bought, unit: string): bigint | null {
  const name = shownUnit(unit);
  if (name === ingredient.base_unit) return ONE;
  if (name === big(ingredient.base_unit)) return 1000n * ONE;
  return micro(ingredient.purchase_units?.find((u) => u.name === unit)?.qty_base);
}

/** A typed quantity in base units, in millionths; null when it is no quantity. */
export function toBase(ingredient: Bought, qty: string, unit: string): bigint | null {
  const typed = micro(qty);
  const each = factor(ingredient, unit);
  return typed === null || each === null ? null : divide(typed * each, ONE);
}

/** An amount in the first of these units that says it exactly; if none does, in the base unit. */
export function inUnit(ingredient: Bought, base: bigint, units: readonly string[]) {
  for (const unit of units) {
    const each = factor(ingredient, unit);
    if (each === null || each === 0n) continue;
    const qty = wire(divide(base * ONE, each));
    if (toBase(ingredient, qty, unit) === base) return { qty, unit };
  }
  return { qty: wire(base), unit: ingredient.base_unit as string };
}

/** What a new ingredient can be measured in, and the packs it can come in. */
export const MEASURES = ['kg', 'g', 'L', 'ml', 'pza'] as const;
export const PACKS = ['caja', 'paquete', 'bolsa', 'costal', 'lata', 'botella'] as const;
type Measure = (typeof MEASURES)[number];
type Pack = (typeof PACKS)[number];
export type NewUnit = Measure | Pack;
export const isPack = (unit: NewUnit): unit is Pack => (PACKS as readonly string[]).includes(unit);

/** The largest amount and the largest pack the database keeps, in millionths. */
const MOST = 10n ** 18n;
const MOST_IN_PACK = 10n ** 16n;

/**
 * One `unit` in base units, in millionths, and the packs to keep (the outer one first): a box of
 * 12 cans of 355 ml is 4260 ml. `holds` says what each pack brings, from the outside in. `bad` is
 * the index of the one with no amount, or with one that cannot be kept.
 */
export function newUnit(
  unit: NewUnit,
  holds: readonly { qty: string; unit: NewUnit }[],
): { base: BaseUnit; size: bigint; packs: { name: Pack; size: bigint }[] } | { bad: number } {
  if (!isPack(unit)) {
    const base = unit === 'pza' ? 'pza' : unit === 'kg' || unit === 'g' ? 'g' : 'ml';
    return { base, size: unit === big(base) ? per(base) * ONE : ONE, packs: [] };
  }
  const [mine, ...rest] = holds;
  const qty = micro(mine?.qty) ?? 0n;
  if (mine === undefined || qty === 0n) return { bad: 0 };
  const inside = newUnit(mine.unit, rest);
  if ('bad' in inside) return { bad: inside.bad + 1 };
  const size = divide(qty * inside.size, ONE);
  if (size === 0n || size >= MOST_IN_PACK) return { bad: 0 };
  return { base: inside.base, size, packs: [{ name: unit, size }, ...inside.packs] };
}

/** A typed amount of something of `size`, in base units; null when it cannot be kept: more than
 * fits, or so little that it would be nothing. */
export function amountOf(typed: string, size: bigint): bigint | null {
  const value = micro(typed) ?? 0n;
  const base = divide(value * size, ONE);
  return base >= MOST || (value > 0n && base === 0n) ? null : base;
}

/** Pesos for something of `size`, as the wire's cost per base unit. */
export const costPer = (typed: string, size: bigint): bigint =>
  divide((micro(typed) ?? 0n) * ONE, size);

/** What an amount is worth still fits in whole centavos. */
export const worthFits = (base: bigint, cost: bigint): boolean =>
  (base * cost * 100n) / (ONE * ONE) <= BigInt(Number.MAX_SAFE_INTEGER);

function decimals(value: bigint, places: number): string {
  const step = 10n ** BigInt(6 - places);
  const units = divide(value, step);
  const scale = 10n ** BigInt(places);
  const whole = (units / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (units % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return places === 0 || frac === '' ? whole : `${whole}.${frac}`;
}

/** 4500 g reads "4.5 kg"; 504 g stays. Below zero it carries a real minus sign. */
export function qtyText(value: bigint, unit: BaseUnit): string {
  const size = value < 0n ? -value : value;
  // the unit follows the rounded number: 999.6 g is "1 kg", never "1,000 g"
  const text =
    unit !== 'pza' && divide(size, ONE) >= 1000n
      ? `${decimals(size / 1000n, 2)} ${big(unit)}`
      : `${decimals(size, unit === 'pza' ? 1 : 0)} ${unit}`;
  return value < 0n && !text.startsWith('0 ') ? `−${text}` : text;
}

/** An amount and its minimum as `qtyText` says them; with the decimals it takes when they would read the same. */
export function haveAndLeast(have: bigint, least: bigint, unit: BaseUnit): [string, string] {
  let said: [string, string] = [qtyText(have, unit), qtyText(least, unit)];
  const exact = (v: bigint, places: number) =>
    `${v < 0n ? '−' : ''}${decimals(v < 0n ? -v : v, places)} ${unit}`;
  for (let places = 0; said[0] === said[1] && places <= 6; places += 1) {
    said = [exact(have, places), exact(least, places)];
  }
  return said;
}

/** What an amount in base units reads in kg, L or pza, as an input's value: "1.5". */
export const inBig = (base: string | null | undefined, unit: BaseUnit): string => {
  const value = micro(base);
  return value === null ? '' : wire(divide(value, per(unit)));
};

/* ---- money ---- */

/** A cost per g, ml or piece as pesos per kg, L or piece: "$89.00". */
export const bigCost = (cost: string, unit: BaseUnit): string =>
  pesos(Number(divide((micro(cost) ?? 0n) * per(unit), 10_000n)));

/** The same as an input's value, to the centavo: "89". */
export const shownCost = (cost: string, unit: BaseUnit): string =>
  wire(divide((micro(cost) ?? 0n) * per(unit), 10_000n) * 10_000n);

/** Pesos per kg, L or piece as typed, as the wire's cost per base unit. */
export const baseCost = (typed: string, unit: BaseUnit): DecimalString =>
  wire(divide(micro(typed) ?? 0n, per(unit)));

/** Typed pesos in centavos; null when nothing (or not money) was typed. */
export function typedCents(text: string): Centavos | null {
  const value = micro(text);
  return value === null || value % 10_000n !== 0n ? null : centavos(Number(value / 10_000n));
}

/** What a kg, L or piece came out at, without the 16% IVA when the total carries it. */
export function netCost(paid: number, iva: boolean, base: bigint, unit: BaseUnit): string {
  const cents = BigInt(paid) * per(unit) * ONE;
  return pesos(Number(iva ? divide(cents * 100n, base * 116n) : divide(cents, base)));
}

/* ---- names ---- */

export const plain = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
/** The one with this name: capitals, accents and spaces do not make another. */
export const named = <N extends { name: string }>(all: readonly N[], name: string) =>
  all.find((each) => plain(each.name) === plain(name));
/** Every word typed is somewhere in the name. */
export const matches = (name: string, text: string): boolean =>
  plain(text)
    .split(/\s+/)
    .every((word) => plain(name).includes(word));
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'es');

/* ---- what there is ---- */

/** An ingredient and what the branch has of it. */
export interface Item {
  id: string;
  name: string;
  unit: BaseUnit;
  ingredient: Ingredient;
  /** Millionths of a base unit. */
  have: bigint;
  /** Null: no minimum here. */
  min: bigint | null;
  /** Null: no maximum here. */
  max: bigint | null;
}

export const isLow = (i: Item): boolean => i.have <= 0n || (i.min !== null && i.have < i.min);

/** `count`: below zero, so nobody knows. `under`: below its minimum. `low`: about to be. */
export type Level = 'count' | 'under' | 'low' | 'ok';

/** `low` is up to 40 % over the minimum, but never a full shelf. A minimum of 0 warns of nothing. */
export function levelOf({ have, min, max }: Pick<Item, 'have' | 'min' | 'max'>): Level {
  if (have < 0n) return 'count';
  if (min === null || min === 0n) return 'ok';
  if (have < min) return 'under';
  if (max !== null && have >= max) return 'ok';
  return have * 10n <= min * 14n ? 'low' : 'ok';
}

/** The bar: full is the maximum, the line is the minimum. Null with no maximum: it would say
 * nothing true. Numbers only to draw it. */
export function barOf({ have, min, max }: Pick<Item, 'have' | 'min' | 'max'>) {
  if (max === null || max === 0n) return null;
  return {
    max: Number(max),
    value: have < 0n ? 0 : Number(have),
    ...(min === null || min === 0n ? {} : { mark: Number(min) }),
  };
}

/** What there is, as a person reads it. Below zero nobody knows, so the figure is not shown. */
export const haveText = (have: bigint, unit: BaseUnit): string =>
  have < 0n ? '—' : qtyText(have, unit);

/** What is bought, with what the branch has (0 with no row), low ones first. */
export function stockItems(
  ingredients: readonly Ingredient[],
  stock: readonly StockItem[],
  place: string,
): Item[] {
  const rows = new Map(stock.map((s) => [s.ingredient_id, s]));
  return ingredients
    .filter((i) => i.is_prepared !== true && i.is_active !== false)
    .map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.base_unit,
      ingredient: i,
      have: micro(rows.get(i.id)?.on_hand) ?? 0n,
      min: micro(levelAt(i.levels, place)?.min_qty),
      max: micro(levelAt(i.levels, place)?.max_qty),
    }))
    .sort((a, b) => Number(isLow(b)) - Number(isLow(a)) || byName(a, b));
}

const levelAt = (levels: readonly StockLevel[] | undefined, place: string) =>
  levels?.find((l) => l.location_id === place);

/** The levels to save: only what `change` says of this branch; its area and tolerance, and the
 * other branches, stay. */
export function withLevels(
  levels: readonly StockLevel[],
  place: string,
  change: Pick<StockLevel, 'min_qty' | 'max_qty'>,
): StockLevel[] {
  const mine = levelAt(levels, place);
  if (mine === undefined) return [...levels, { location_id: place, ...change }];
  return levels.map((l) => (l === mine ? { ...l, ...change } : l));
}

/** A count's differences: a gram or a hundredth of a piece is rounding, not a change. */
export interface Change {
  item: Item;
  counted: bigint;
  diff: bigint;
}
const least = (unit: BaseUnit) => (unit === 'pza' ? ONE / 20n : ONE / 2n);
export function countChanges(items: readonly Item[], typed: ReadonlyMap<string, string>): Change[] {
  return items.flatMap((item) => {
    const counted = toBase(item.ingredient, typed.get(item.id) ?? '', big(item.unit));
    if (counted === null) return [];
    const diff = counted - item.have;
    return (diff < 0n ? -diff : diff) >= least(item.unit) ? [{ item, counted, diff }] : [];
  });
}

/** What a count found, most money first (as the server sorts it): what passes the tolerance, the
 * small differences, and the money that was missing in the first ones. */
export function countFindings(lines: readonly VarianceLine[]) {
  const seen = lines.flatMap((line) => {
    const diff = micro(line.difference_qty) ?? 0n;
    return (diff < 0n ? -diff : diff) >= least(line.base_unit) ? [{ line, diff }] : [];
  });
  const over = seen.filter((x) => x.line.over_tolerance);
  return {
    over,
    small: seen.filter((x) => !x.line.over_tolerance),
    missing: over.reduce((sum, x) => sum - (x.diff < 0n ? (x.line.difference_value ?? 0) : 0), 0),
  };
}

/* ---- days ---- */

const DAY = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "09:05", or "09:05:12". */
export const hourText = (instant: string, seconds = false): string =>
  new Date(instant).toLocaleTimeString('es-MX', {
    hour: '2-digit',
    minute: '2-digit',
    second: seconds ? '2-digit' : undefined,
    hourCycle: 'h23',
    timeZone: ZONE,
  });

/** "2026-12-19" is "19 dic". */
export const shortDay = (date: string): string =>
  DAY.format(new Date(`${date}T12:00:00Z`)).replace('.', '');

/** What tells each count from the others: its day, with its hour when that day has two and its
 * year when it is not this one. */
export function countNames(closed: readonly string[], today: string): string[] {
  const days = closed.map(businessDay);
  return days.map((day, n) => {
    const year = day.slice(0, 4);
    const name = year === today.slice(0, 4) ? shortDay(day) : `${shortDay(day)} ${year}`;
    const twice = days.indexOf(day) !== days.lastIndexOf(day);
    return twice ? `${name}, ${hourText(closed[n] ?? '')}` : name;
  });
}

/* ---- recipes ---- */

/** A line while it is edited: what the recipe keeps, with the quantity as typed. */
export interface Line {
  ingredient: Ingredient;
  qty: string;
  unit: string;
  yieldPct: DecimalString | null;
  /** The saved line it came from: its unit may be one the ingredient no longer lists. */
  saved: RecipeLine | null;
}

export function savedLines(recipe: Recipe | null, all: ReadonlyMap<string, Ingredient>): Line[] {
  return (recipe?.lines ?? []).flatMap((l) => {
    const ingredient = all.get(l.ingredient_id);
    if (ingredient === undefined) return [];
    const qty = wire(micro(l.qty) ?? 0n);
    return [{ ingredient, qty, unit: l.unit, yieldPct: l.yield_override_pct ?? null, saved: l }];
  });
}

/** A new line, always in the small unit: "0.5 kg" becomes 500 g. A unit that does not fit the
 * ingredient is ignored. */
export function newLine(ingredient: Ingredient, qty: string | null, unit: string | null): Line {
  const base = ingredient.base_unit;
  const fits = unit !== null && unitsOf(base).includes(unit) ? unit : base;
  const value = qty === null ? null : toBase(ingredient, qty, fits);
  const text = value === null || value === 0n ? '' : wire(value);
  return { ingredient, qty: text, unit: base, yieldPct: null, saved: null };
}

/** Millionths of a millionth of a peso in one peso: costs are added up in these. */
export const FINE = 1_000_000_000_000n;
/** What one base unit of an ingredient costs, in `FINE`; null with no cost. */
export type UnitCost = (ingredient: Ingredient) => bigint | null;
const ofRecord: UnitCost = (ingredient) => {
  const cost = micro(ingredient.current_cost);
  return cost === null ? null : cost * ONE;
};

/** What a line costs, in `FINE`; null with no cost. */
export function lineCost(line: Line, unitCost: UnitCost = ofRecord): bigint | null {
  const cost = unitCost(line.ingredient);
  return cost === null ? null : usedCost(line.ingredient, line.yieldPct, lineBase(line), cost);
}
/** Its quantity in base units, in millionths. */
export function lineBase(line: Line): bigint {
  const was = line.saved;
  return (
    toBase(line.ingredient, line.qty, line.unit) ??
    (was === null
      ? 0n
      : divide((micro(line.qty) ?? 0n) * (micro(was.qty_base) ?? 0n), micro(was.qty) ?? ONE))
  );
}

/** Of what is bought, only the usable part goes on the plate; what a preparation loses is
 * already in how much its recipe makes. */
export function usedCost(
  ingredient: Ingredient,
  yieldPct: string | null | undefined,
  base: bigint,
  cost: bigint,
): bigint | null {
  if (ingredient.is_prepared === true) return divide(base * cost, ONE);
  const pct = micro(yieldPct ?? ingredient.yield_pct) ?? 0n;
  return pct <= 0n ? null : divide(base * cost * 100n, pct);
}

export const finePesos = (value: bigint): string => pesos(fineCents(value));
const fineCents = (value: bigint): number => Number(divide(value * 100n, FINE));

/** The whole recipe, and how many of its lines have no cost. */
export function recipeCost(
  lines: readonly Line[],
  unitCost: UnitCost = ofRecord,
): { cost: bigint; missing: number } {
  const costs = lines.map((l) => lineCost(l, unitCost));
  return {
    cost: costs.reduce<bigint>((sum, c) => sum + (c ?? 0n), 0n),
    missing: costs.filter((c) => c === null).length,
  };
}

/** The cost of one unit of what the recipe makes; null when it makes nothing. */
export function perYield(cost: bigint, yieldQty: bigint | null): bigint | null {
  return yieldQty === null || yieldQty <= 0n ? null : divide(cost * ONE, yieldQty);
}

/** A dish's margin while its recipe is typed, judged as it is shown: "62%" reaches a goal of 62. */
export function liveMargin(dish: DishCost, cost: bigint): Margin | null {
  if (dish.price_net <= 0) return null;
  const net = BigInt(dish.price_net) * (FINE / 100n);
  return margin(Number(divide((net - cost) * 1000n, net)), dish);
}

export interface Margin {
  pct: string;
  goal: string;
  reaches: boolean;
}
const tenths = (pct: string) => Number(divide(100n * ONE - (micro(pct) ?? 0n), ONE / 10n));
type Target = Pick<DishCost, 'target_food_cost_pct'>;
const margin = (real: number, dish: Target, reaches?: boolean): Margin => {
  const goal = tenths(dish.target_food_cost_pct);
  return {
    pct: `${String(real / 10)}%`,
    goal: `${String(goal / 10)}%`,
    reaches: reaches ?? real >= goal,
  };
};

/** The margin of what is saved: the server's numbers, and the server says which side it is on. */
export function savedMargin(
  dish: Target & Pick<DishCost, 'food_cost_pct' | 'over_target'>,
): Margin | null {
  if (dish.food_cost_pct === null || dish.food_cost_pct === undefined) return null;
  const goal = tenths(dish.target_food_cost_pct);
  const real = tenths(dish.food_cost_pct);
  // rounding never makes a dish below its goal read as on it, nor the other way
  const shown = dish.over_target ? Math.min(real, goal - 1) : Math.max(real, goal);
  return margin(shown, dish, !dish.over_target);
}

/** A row of Recetas: a dish of the menu or a preparation. */
export type RecipeRow = { id: string; name: string; recipe: Recipe | null } & (
  { dish: DishCost; prep: null } | { dish: null; prep: Ingredient }
);

/** No recipe first, then no cost, then the dishes furthest under their goal, then preparations. */
export function recipeRows(
  dishes: readonly DishCost[],
  ingredients: readonly Ingredient[],
  recipes: readonly Recipe[],
): RecipeRow[] {
  const of = new Map(recipes.map((r) => [r.target_id, r]));
  const rank = (r: RecipeRow): number => {
    if (r.dish === null) return 3;
    if (r.recipe === null) return 0;
    return savedMargin(r.dish) === null ? 1 : 2;
  };
  const gap = (r: RecipeRow): bigint => {
    if (r.dish === null) return 0n;
    return (micro(r.dish.target_food_cost_pct) ?? 0n) - (micro(r.dish.food_cost_pct) ?? 0n);
  };
  const compare = (a: RecipeRow, b: RecipeRow) => {
    const by = rank(a) - rank(b);
    if (by !== 0) return by;
    const away = rank(a) === 2 ? gap(a) - gap(b) : 0n;
    return away === 0n ? byName(a, b) : away < 0n ? -1 : 1;
  };
  return [
    ...dishes.map((d) => {
      const recipe = of.get(d.menu_item_id) ?? null;
      return { id: d.menu_item_id, name: d.name, recipe, dish: d, prep: null };
    }),
    ...ingredients
      .filter((i) => i.is_prepared === true && i.is_active !== false)
      .map((i) => ({ id: i.id, name: i.name, recipe: of.get(i.id) ?? null, dish: null, prep: i })),
  ].sort(compare);
}

/** Whether `id` is `target` or carries it inside: a preparation cannot end up in itself. */
export function contains(
  recipes: ReadonlyMap<string, Recipe>,
  id: string,
  target: string,
): boolean {
  return (
    id === target ||
    (recipes.get(id)?.lines ?? []).some((l) => contains(recipes, l.ingredient_id, target))
  );
}

/** "1,500" is fifteen hundred, as it is written in Mexico; "0,5" and "1,5" are a half more. */
export const plainNumber = (text: string): string =>
  /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(text) ? text.replaceAll(',', '') : text.replace(',', '.');

/* ---- the written line: "60 g tortilla" ---- */

const UNITS: Readonly<Record<string, string>> = {
  ...{ g: 'g', gr: 'g', grs: 'g', gramo: 'g', gramos: 'g', kg: 'kg', kilo: 'kg', kilos: 'kg' },
  ...{ ml: 'ml', l: 'L', lt: 'L', litro: 'L', litros: 'L' },
  ...{ pza: 'pza', pzas: 'pza', pieza: 'pza', piezas: 'pza' },
};

export interface Written {
  /** Null when no quantity was written. */
  qty: string | null;
  unit: string | null;
  name: string;
  options: Ingredient[];
  /** The one it names for sure: Enter adds it. */
  exact: Ingredient | null;
}

export function readLine(text: string, pool: readonly Ingredient[]): Written {
  const m = /^\s*(\d[\d,]*\.?\d*|[.,]\d+)?\s*(.*)$/s.exec(text);
  const typed = m?.[1] === undefined ? undefined : plainNumber(m[1]);
  const qty = typed === undefined || micro(typed) === null ? null : typed;
  const words = (m?.[2] ?? '').trim().split(/\s+/);
  const first = plain(words[0] ?? '').replace('.', '');
  const unit = qty !== null && Object.hasOwn(UNITS, first) ? (UNITS[first] ?? null) : null;
  if (unit !== null) words.shift();
  if (plain(words[0] ?? '') === 'de') words.shift();
  const name = words.join(' ');
  if (name === '') return { qty, unit, name, options: [], exact: null };
  const starts = (i: Ingredient) => Number(plain(i.name).startsWith(plain(name)));
  const find = (what: string) =>
    pool
      .filter((i) => matches(i.name, what))
      .sort((a, b) => starts(b) - starts(a) || a.name.length - b.name.length);
  const found = find(name);
  const options = found.length > 0 ? found : find(name.replace(/(es|s)$/i, '')); // "jitomates"
  const same = options.find((i) => plain(i.name) === plain(name));
  return {
    qty,
    unit,
    name,
    options,
    exact: same ?? (options.length === 1 ? (options[0] ?? null) : null),
  };
}
