import type { CostComponent, DishCost } from '@tamal/api-client';

/**
 * The dish costing screen's pure parts: ordering, filtering and showing. Every amount and the cost
 * percentage come from the API (`GET /v1/costing/dishes`); only the profit's percentage, which it
 * does not send, is made here (`shares`). Money arrives in integer centavos and is shown with
 * integer arithmetic; percentages and quantities arrive as decimal strings.
 */

/** Centavos as pesos: "$1,250.05"; a loss keeps its sign in front: "-$1.50". */
export function pesos(centavos: number): string {
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  const whole = Math.floor(abs / 100);
  const rest = String(abs - whole * 100).padStart(2, '0');
  return `${sign}$${whole.toLocaleString('en-US')}.${rest}`;
}

/** A price as a menu writes it: "$125", "$42.50". */
export const pesosShort = (centavos: number): string => pesos(centavos).replace(/\.00$/, '');

/** "150.000000" -> "150", "0.250000" -> "0.25": a decimal string without its trailing zeros. */
export function fewerZeros(value: string): string {
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}

/** "2026-12-14" -> "14/12/2026": a calendar date as text, with no time zone in it. */
export function dateEs(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y === undefined || m === undefined || d === undefined ? iso : `${d}/${m}/${y}`;
}

/** Orders only; the value is never shown or added. */
const order = (value: string | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

/** What leaves the most pesos first; a dish with no cost has no profit and goes last. */
export function sortByProfit(rows: readonly DishCost[]): DishCost[] {
  return [...rows].sort(
    (a, b) =>
      (b.margin ?? -Infinity) - (a.margin ?? -Infinity) || a.name.localeCompare(b.name, 'es'),
  );
}

/**
 * Cost and profit as percentages of the price without IVA. The cost is the API's, to one decimal,
 * and the profit is what is left of 100, so the two shown always add up to it.
 */
export function shares(
  d: Pick<DishCost, 'food_cost_pct'>,
): { cost: string; profit: string } | null {
  if (d.food_cost_pct === null || d.food_cost_pct === undefined) return null;
  const tenths = Math.round(Number(d.food_cost_pct) * 10);
  return { cost: `${String(tenths / 10)}%`, profit: `${String((1000 - tenths) / 10)}%` };
}

export type Segment = 'all' | 'norecipe';

/** The dishes that have a recipe, by id: the API says "no cost" also when only a price is missing. */
export type WithRecipe = ReadonlySet<string>;

const noRecipe = (d: DishCost, recipes: WithRecipe) =>
  d.cost == null && !recipes.has(d.menu_item_id);

export interface CostFilter {
  text: string;
  categoryId: string;
  segment: Segment;
}

const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

export function filterDishes(
  rows: readonly DishCost[],
  recipes: WithRecipe,
  filter: CostFilter,
): DishCost[] {
  const text = plain(filter.text.trim());
  return rows.filter(
    (r) =>
      (text === '' || plain(r.name).includes(text)) &&
      (filter.categoryId === '' || r.category_id === filter.categoryId) &&
      (filter.segment === 'all' || noRecipe(r, recipes)),
  );
}

/** The ingredients that weigh most in a dish's cost (the ones worth a price history). */
export function topComponents(components: readonly CostComponent[], n: number): CostComponent[] {
  return components
    .filter((c) => c.share_pct !== null && c.share_pct !== undefined)
    .sort((a, b) => (order(b.share_pct) ?? 0) - (order(a.share_pct) ?? 0))
    .slice(0, n);
}

export function segmentCounts(
  rows: readonly DishCost[],
  recipes: WithRecipe,
): Record<Segment, number> {
  return { all: rows.length, norecipe: rows.filter((r) => noRecipe(r, recipes)).length };
}

/** A percentage with at most one decimal: "43.1%", "30%". */
export function pct1(value: string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${String(Math.round(Number(value) * 10) / 10)}%`;
}
