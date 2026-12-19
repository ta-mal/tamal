import type { ItemPerformance } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import { DISHES_ES as T } from './summaryStrings';

/**
 * A food cost above this (percent of the net sale) is a low margin: the amber "Revisa".
 * shortcut: a fixed 40%, not the tenant's target_food_cost_pct that Costeo uses; upgrade when the
 * dashboard carries the target.
 */
const LOW_MARGIN_FOOD_COST = 40;

const UNITS = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });

/** "613.000000" -> "613"; "4.478616" -> "4.5". */
export function unitsText(units: string): string {
  return UNITS.format(Number(units));
}

/** Whole pesos when there are no centavos, as the rest of Resumen. */
export function wholePesos(centavos: number): string {
  const text = formatCentavos(centavos);
  return text.replace(/\.00$/, '').replace('-', '−');
}

/** Why a dish is in "Deja poco": its margin as a percent of its sales, or that it has no recipe. */
export function whyText(item: ItemPerformance): string {
  if (item.margin === null || item.margin === undefined) return T.noRecipe;
  if (item.food_cost_pct === null || item.food_cost_pct === undefined) {
    return T.marginPesos(wholePesos(item.margin));
  }
  return T.marginPct(Math.round(100 - Number(item.food_cost_pct)));
}

export function isLowMargin(item: ItemPerformance): boolean {
  return (
    item.food_cost_pct !== null &&
    item.food_cost_pct !== undefined &&
    Number(item.food_cost_pct) > LOW_MARGIN_FOOD_COST
  );
}

/** The worst dishes that are not also among the best (a small menu would list a star twice). */
export function worstOnly(top: ItemPerformance[], bottom: ItemPerformance[]): ItemPerformance[] {
  const stars = new Set(top.map((i) => i.menu_item_id));
  return bottom.filter((i) => !stars.has(i.menu_item_id));
}
