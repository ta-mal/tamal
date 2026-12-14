import type { CostComponent, DishCost } from '@tamal/api-client';

/**
 * The dish costing screen's pure parts: ordering, filtering and showing. Every number on the
 * screen comes from the API (`GET /v1/costing/dishes`): nothing here computes a cost, a
 * percentage or a margin. Money arrives in integer centavos and is shown with integer
 * arithmetic; percentages and quantities arrive as decimal strings and are shown as text.
 */

export type CostSort =
  'margin-desc' | 'margin-asc' | 'pct-desc' | 'pct-asc' | 'name' | 'price-desc';

export const COST_SORTS: readonly CostSort[] = [
  'margin-desc',
  'margin-asc',
  'pct-desc',
  'pct-asc',
  'name',
  'price-desc',
];

/** Centavos as pesos: "$1,250.05"; a loss keeps its sign in front: "-$1.50". */
export function pesos(centavos: number): string {
  const sign = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  const whole = Math.floor(abs / 100);
  const rest = String(abs - whole * 100).padStart(2, '0');
  return `${sign}$${whole.toLocaleString('en-US')}.${rest}`;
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

/** Compares two possibly-missing numbers; a missing one always goes last. */
function byNumber(a: number | null, b: number | null, direction: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * direction;
}

export function sortDishes(rows: readonly DishCost[], sort: CostSort): DishCost[] {
  const copy = [...rows];
  const name = (a: DishCost, b: DishCost) => a.name.localeCompare(b.name, 'es');
  copy.sort((a, b) => {
    switch (sort) {
      case 'margin-desc':
        return byNumber(a.margin ?? null, b.margin ?? null, -1) || name(a, b);
      case 'margin-asc':
        return byNumber(a.margin ?? null, b.margin ?? null, 1) || name(a, b);
      case 'pct-desc':
        return byNumber(order(a.food_cost_pct), order(b.food_cost_pct), -1) || name(a, b);
      case 'pct-asc':
        return byNumber(order(a.food_cost_pct), order(b.food_cost_pct), 1) || name(a, b);
      case 'price-desc':
        return b.price - a.price || name(a, b);
      case 'name':
        return name(a, b);
    }
  });
  return copy;
}

export interface CostFilter {
  text: string;
  categoryId: string;
  onlyOver: boolean;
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
      (!filter.onlyOver || r.over_target),
  );
}

/** The ingredients that weigh most in a dish's cost (the ones worth a price history). */
export function topComponents(components: readonly CostComponent[], n: number): CostComponent[] {
  return components
    .filter((c) => c.share_pct !== null && c.share_pct !== undefined)
    .sort((a, b) => (order(b.share_pct) ?? 0) - (order(a.share_pct) ?? 0))
    .slice(0, n);
}
