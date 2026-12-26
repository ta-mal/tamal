import type { Centavos, Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { cappedSum } from '@tamal/money';

/**
 * #1597 (proposed, recommended default "rehacer-libre"): the dishes remade with "Rehacer", as the
 * server counts them on the corte (`tamal_pos_core.remakes`). A remake is a `line_remade` event that
 * names a line of its own order (`data.line_id`, a UUID in its canonical form, any case); its cost
 * is the one the server wrote when it first stored it (`waste_cost`); none yet: "sin costo
 * registrado". Pure functions of the documents.
 */

const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The line of `order` a remake names, or undefined (another kind of event, or no such line). */
export function remadeLine(order: Order, event: OrderEvent): OrderLine | undefined {
  if (event.kind !== 'line_remade') return undefined;
  const named: unknown = event.data?.line_id;
  if (typeof named !== 'string' || !CANONICAL.test(named)) return undefined;
  const wanted = named.toLowerCase();
  return (order.lines ?? []).find((line) => line.id.toLowerCase() === wanted);
}

export interface RemakeTotals {
  count: number;
  cost: Centavos;
  withoutCost: number;
}

/**
 * The remakes of `orders` (of a sent line still on its order: a dish taken off counts as its
 * void only), what their dishes cost (capped) and how many have no cost.
 */
export function remakeTotals(orders: readonly Order[]): RemakeTotals {
  let count = 0;
  let withoutCost = 0;
  const costs: Centavos[] = [];
  for (const order of orders) {
    for (const event of order.events ?? []) {
      const line = remadeLine(order, event);
      if (line === undefined || line.void != null || line.sent_at == null) continue;
      count += 1;
      if (event.waste_cost == null) withoutCost += 1;
      else costs.push(event.waste_cost);
    }
  }
  return { count, cost: cappedSum(costs), withoutCost };
}
