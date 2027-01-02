import type { Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import { pickupMs } from '../../../local/pickup';
import { counts, isWeightLine, wholeQty } from '../order/lines';
import { stageOf } from '../orders';
import { byAttention } from './floor';
import { type KitchenWait, type KitchenWaitOptions, kitchenWaitOf } from './kitchenWait';
import { readyAtOf } from './readyAge';

/**
 * #1600 (proposed, waiter loop r11): what a take-out card in "Sin mesa" says about its bag. The
 * kitchen's state is the table tile's own (`kitchenWaitOf`, so an unproven "Listo" never reads
 * as ready), a one-line summary of the dishes tells two bags apart, and the cards that are ready
 * come first and are never folded behind "Ver todos".
 */

/** How many dishes the one-line summary names before it cuts with "…". */
const NAMED = 2;
/** The cards that show before "Ver todos" when none is ready (#1300). */
const FIRST_SHOWN = 2;

/** The kitchen's state of one order with no table; none once its bill is asked for or paid. */
export function takeoutKitchen(
  order: Order,
  nowMs: number,
  options: KitchenWaitOptions,
): KitchenWait | null {
  return stageOf(order, nowMs) === 'open' ? kitchenWaitOf([order], nowMs, options) : null;
}

/**
 * "1 Gringa de pastor · 1 Cerveza Corona": the dishes that stand on the order, the same dish
 * added twice as one. After two dishes it ends with "· …". Empty when nothing stands.
 */
export function dishSummary(order: Order, weightItems?: ReadonlySet<string>): string {
  // A dish sold by count: its first line keeps its place and a repeat adds to the count. A
  // weight ("2 kg") is its own entry, even when its quantity is a whole number.
  const entries: { name: string; qty: number | null; text: string }[] = [];
  const byName = new Map<string, number>();
  for (const line of (order.lines ?? []).filter(counts)) {
    const qty = isWeightLine(line, weightItems) ? null : wholeQty(line.qty);
    if (qty === null) {
      entries.push({ name: line.name, qty: null, text: formatLineQty(line, weightItems) });
      continue;
    }
    const slot = byName.get(line.name);
    const entry = slot === undefined ? undefined : entries[slot];
    if (entry?.qty != null) {
      entry.qty += qty;
    } else {
      byName.set(line.name, entries.length);
      entries.push({ name: line.name, qty, text: '' });
    }
  }
  const parts = entries.map((e) => `${e.qty === null ? e.text : String(e.qty)} ${e.name}`);
  const named = parts.slice(0, NAMED).join(' · ');
  return parts.length > NAMED ? `${named} · …` : named;
}

/**
 * The orders with no table, ready ones first (each group in the floor's own order of
 * attention), and how many of them show before "Ver todos": every ready one, and at least two.
 */
export function takeoutsReadyFirst(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions,
): { ordered: Order[]; shown: number } {
  const ready = new Set(
    orders
      .filter((order) => takeoutKitchen(order, nowMs, options)?.state === 'ready')
      .map((order) => order.id),
  );
  const ordered = byAttention(orders);
  // TM-2309: the bag that has waited longest on the pass comes first (one with no Listo time
  // read comes last of them); the sort is stable, so ties keep the floor's own order.
  const readyAt = new Map(
    orders.map((order) => [order.id, readyAtOf([order], nowMs, options) ?? Infinity] as const),
  );
  const first = ordered
    .filter((order) => ready.has(order.id))
    .sort((a, b) => (readyAt.get(a.id) ?? Infinity) - (readyAt.get(b.id) ?? Infinity));
  const rest = ordered.filter((order) => !ready.has(order.id));
  // #1649: a bag for later (soonest pickup first) and a named bag are told apart by that, so
  // neither hides behind "Ver todos".
  const later = rest
    .filter((order) => order.pickup_at != null)
    .sort((a, b) => (pickupMs(a) ?? 0) - (pickupMs(b) ?? 0));
  const named = rest.filter((order) => order.pickup_at == null && (order.name ?? '').trim() !== '');
  const others = rest.filter(
    (order) => order.pickup_at == null && (order.name ?? '').trim() === '',
  );
  return {
    ordered: [...first, ...later, ...named, ...others],
    shown: Math.max(FIRST_SHOWN, first.length + later.length + named.length),
  };
}
