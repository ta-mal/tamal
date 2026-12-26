import type { Order } from '@tamal/api-client';
import { formatLineQty } from '@tamal/tickets';
import { counts, wholeQty } from '../order/lines';
import { stageOf } from '../orders';
import { byAttention } from './floor';
import { type KitchenWait, type KitchenWaitOptions, kitchenWaitOf } from './kitchenWait';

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
  const parts: string[] = [];
  const whole = new Map<string, number>();
  for (const line of (order.lines ?? []).filter(counts)) {
    const qty = wholeQty(line.qty);
    if (qty === null) {
      parts.push(`${formatLineQty(line, weightItems)} ${line.name}`);
      continue;
    }
    // The first of a dish keeps its place; a repeat adds to it.
    const slot = whole.get(line.name);
    if (slot === undefined) {
      whole.set(line.name, parts.length);
      parts.push(`${qty} ${line.name}`);
    } else {
      const text = parts[slot] ?? '';
      const before = Number(text.slice(0, text.indexOf(' ')));
      parts[slot] = `${before + qty} ${line.name}`;
    }
  }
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
  const first = ordered.filter((order) => ready.has(order.id));
  const rest = ordered.filter((order) => !ready.has(order.id));
  return { ordered: [...first, ...rest], shown: Math.max(FIRST_SHOWN, first.length) };
}
