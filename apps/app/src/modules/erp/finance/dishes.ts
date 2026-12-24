import type { ItemPerformance } from '@tamal/api-client';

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
