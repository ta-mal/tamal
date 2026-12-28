import type { Order, OrderLine } from '@tamal/api-client';
import { isProven, type KitchenStaff, vouchedIds } from '../modules/pos/order/allergy';
import { readyLineIds } from './kitchenRecall';
import { liveLineIds } from './orderDocs';

const NOBODY: KitchenStaff = new Map();

/** The lines a counted `served` names (#1543; #1580: only one proven or vouched for). */
function servedIds(order: Order): Set<string> {
  const found = new Set<string>();
  const vouched = vouchedIds(order);
  for (const event of order.events ?? []) {
    if (event.kind !== 'served' || !isProven(event, vouched)) continue;
    const ids: unknown = event.data?.line_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') found.add(id);
  }
  return found;
}

/**
 * #1903 (proposed, recommended default "avisar-meseros", waiter loop r68): the dishes of an open
 * order that already went to the kitchen and now cannot come. The dish is agotado on this
 * tablet's menu, the line stands (sent, not voided) and no counted "Listo" (Cocina's rule,
 * `readyLineIds`, a "Listo" taken back included) or "Lista para servir" names it.
 *
 * Derived on every tablet from the sold-out mark the menu already syncs (contract 5.11, its own
 * clock): no fact of its own, so Cocina, Mesas and the order screen always agree, and the mark
 * goes away everywhere at the next pull once the dish is for sale again ("Hay de nuevo", or the
 * end of a "Por hoy"). A dish the cook finished before it ran out is never marked.
 */
export function soldOutSentLines(
  order: Order,
  soldOut: ReadonlySet<string>,
  kitchen: KitchenStaff = NOBODY,
): OrderLine[] {
  if (order.status !== 'open' || soldOut.size === 0) return [];
  const lines = (order.lines ?? []).filter(
    (line) => line.sent_at != null && line.void == null && soldOut.has(line.menu_item_id),
  );
  if (lines.length === 0) return [];
  // #1302: what a "Listo" or a `served` named stands for the line that holds the rest of it.
  const named = [...readyLineIds(order, kitchen), ...servedIds(order)];
  const finished = new Set([...named, ...liveLineIds(order, named)]);
  return lines.filter((line) => !finished.has(line.id));
}

/** #1903: the names of a table's dishes that ran out after they were sent, each once. */
export function soldOutSentDishes(
  orders: readonly Order[],
  soldOut: ReadonlySet<string>,
  kitchen: KitchenStaff = NOBODY,
): string[] {
  const names = new Set<string>();
  for (const order of orders) {
    for (const line of soldOutSentLines(order, soldOut, kitchen)) names.add(line.name);
  }
  return [...names];
}
