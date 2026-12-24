import type { CostComponent, DishCost } from '@tamal/api-client';

/**
 * The dish costing screen's pure parts: ordering, filtering and showing. Every number on the
 * screen comes from the API (`GET /v1/costing/dishes`): nothing here computes a cost, a
 * percentage or a margin. Money arrives in integer centavos and is shown with integer
 * arithmetic; percentages and quantities arrive as decimal strings and are shown as text.
 */

/** Centavos as pesos: "$1,250.05"; a loss keeps its sign in front: "-$1.50". */
export function pesos(centavos: number): string {
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  const whole = Math.floor(abs / 100);
  const rest = String(abs - whole * 100).padStart(2, '0');
  return `${sign}$${whole.toLocaleString('en-US')}.${rest}`;
}

/** Whole pesos for what is read at a glance: "$125". */
export function pesosRound(centavos: number): string {
  return pesos(Math.round(centavos / 100) * 100).replace(/\.00$/, '');
}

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

/** How many points a dish is over (+) or under (-) its OWN target; null with no cost. */
function gap(d: DishCost): number | null {
  const pct = order(d.food_cost_pct);
  return pct === null ? null : pct - Number(d.target_food_cost_pct);
}

/** The dishes furthest over their own target first; the ones with no cost last. */
export function sortByUrgency(rows: readonly DishCost[]): DishCost[] {
  return [...rows].sort((a, b) => {
    const ga = gap(a);
    const gb = gap(b);
    if (ga === null || gb === null) {
      return (ga === null ? 1 : 0) - (gb === null ? 1 : 0) || a.name.localeCompare(b.name, 'es');
    }
    return gb - ga || a.name.localeCompare(b.name, 'es');
  });
}

export type Segment = 'all' | 'over' | 'norecipe';

/** No cost means no recipe (or an unpriced one): the API calls it `missing`. */
const noRecipe = (d: DishCost) => d.confidence === 'missing';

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

export function filterDishes(rows: readonly DishCost[], filter: CostFilter): DishCost[] {
  const text = plain(filter.text.trim());
  return rows.filter(
    (r) =>
      (text === '' || plain(r.name).includes(text)) &&
      (filter.categoryId === '' || r.category_id === filter.categoryId) &&
      (filter.segment === 'all' || (filter.segment === 'over' ? r.over_target : noRecipe(r))),
  );
}

/** The ingredients that weigh most in a dish's cost (the ones worth a price history). */
export function topComponents(components: readonly CostComponent[], n: number): CostComponent[] {
  return components
    .filter((c) => c.share_pct !== null && c.share_pct !== undefined)
    .sort((a, b) => (order(b.share_pct) ?? 0) - (order(a.share_pct) ?? 0))
    .slice(0, n);
}

export function segmentCounts(rows: readonly DishCost[]): Record<Segment, number> {
  return {
    all: rows.length,
    over: rows.filter((r) => r.over_target).length,
    norecipe: rows.filter(noRecipe).length,
  };
}

/** The cost per portion that would hit the dish's target: its share of the price without IVA. */
export function costToTarget(d: DishCost): number {
  return Math.round((d.price_net * Number(d.target_food_cost_pct)) / 100);
}

/** A percentage with at most one decimal: "43.1%", "30%". */
export function pct1(value: string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${String(Math.round(Number(value) * 10) / 10)}%`;
}

/** How many dishes reach their margin goal, out of those that have a cost. */
export function reachCount(rows: readonly DishCost[]): { reach: number; total: number } {
  const costed = rows.filter((r) => order(r.food_cost_pct) !== null);
  return { reach: costed.filter((r) => !r.over_target).length, total: costed.length };
}

/**
 * The same figures read as earnings: margin = 100 - cost %, goal = 100 - target %. Kept in
 * whole tenths so no float noise shows. The API's `over_target` decides the side: rounding
 * must never make a dish below its goal read as on it (69.96 against 70 shows "69.9%").
 */
export function marginAgainstGoal(d: DishCost): { margin: string | null; goal: string } {
  const tenths = (pct: string) => Math.round((100 - Number(pct)) * 10);
  const goal = tenths(d.target_food_cost_pct);
  const label = `${String(goal / 10)}%`;
  if (d.food_cost_pct === null || d.food_cost_pct === undefined) {
    return { margin: null, goal: label };
  }
  const real = tenths(d.food_cost_pct);
  const margin = d.over_target ? Math.min(real, goal - 1) : Math.max(real, goal);
  return { margin: `${(margin / 10).toFixed(1)}%`, goal: label };
}
