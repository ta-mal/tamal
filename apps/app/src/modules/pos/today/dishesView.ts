import { type DecimalString, decimal, type SalesReport } from '@tamal/api-client';
import { formatQty } from '@tamal/tickets';
import { TODAY_ES as T } from './todayStrings';

/**
 * #1859 (proposed, recommended default "mas-vendido"; waiter loop r59): "Lo más vendido hoy" on a
 * manager's "Ventas de hoy". Every figure is the server's (`GET /v1/reports/sales`, `group_by`
 * `item`, no dates): it picks the business day, counts only units paid for (voids, courtesies and
 * refunded units out) and sorts them (most units, then the most money). The tablet only cuts the
 * first five and says what refunds took out, so the dishes add up to "Vendido".
 */
export const TOP_DISHES = 5;

export interface DishRow {
  id: string;
  name: string;
  /** "3 vendidos", "1 vendido", "0.75 kg". */
  units: string;
  amount: number;
}

export interface DishesView {
  top: DishRow[];
  all: DishRow[];
  /** How many dishes the full list has beyond the first five. */
  more: number;
  /** The rows' money: "Vendido" less `refunds`. */
  sum: number;
  /** What dish refunds gave back of the day's bills (the server's `dish_refunds`). */
  refunds: number;
}

/** A quantity as the list shows it: a count, or kilos when it has decimals. */
// TODO: #1859 a dish sold by weight in whole kilos reads as a count: the row carries no unit.
function unitsText(units: DecimalString | null | undefined): string {
  const shown = formatQty(units ?? decimal('0'));
  return shown.includes('.') ? T.kilos(shown) : T.unitsSold(shown);
}

export function dishesView(byItem: SalesReport): DishesView {
  const all = byItem.rows.map((r) => ({
    id: r.key,
    name: r.label,
    units: unitsText(r.units),
    amount: r.net_sales,
  }));
  return {
    top: all.slice(0, TOP_DISHES),
    all,
    more: Math.max(0, all.length - TOP_DISHES),
    sum: all.reduce((sum, r) => sum + r.amount, 0),
    refunds: byItem.total.dish_refunds ?? 0,
  };
}
