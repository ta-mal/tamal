import type { Order } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { minutesSince } from '../../../local/kitchenDocs';
import { waitingLines } from '../../../local/lineHold';
import { type KitchenWaitOptions, kitchenWaitOf } from './kitchenWait';
import { platesIn } from '../order/lines';

/**
 * TM-2169 (proposed, recommended default (waiter loop r133)): what the floor says about a dish
 * held "En espera" (#1714), so a main nobody fires is not forgotten. Its age counts from when the
 * rest of its order was sent ("1 en espera · 12 min"); it turns amber once every sent dish is
 * Listo or served (nothing is left in the kitchen to wait for); then a chip sends the held
 * dishes in one tap. A held dish still never counts toward the kitchen's wait or a waiter's
 * longest wait (#1813): these functions only read, they change no other count.
 */
export interface HeldAge {
  /** Whole minutes since the first dish of the order was sent. */
  minutes: number;
  /** Every sent dish is Listo or served: the held dishes are what the guests wait for. */
  late: boolean;
}

/** The held dishes' age on one order, or null: nothing held, or nothing of the order sent yet. */
export function heldAgeOf(
  order: Order,
  nowMs: number,
  options: KitchenWaitOptions = {},
): HeldAge | null {
  if (waitingLines(order).length === 0) return null;
  let first: number | null = null;
  for (const line of order.lines ?? []) {
    if (line.sent_at == null || !counts(line)) continue;
    const at = Date.parse(line.sent_at);
    if (!Number.isNaN(at)) first = first === null ? at : Math.min(first, at);
  }
  if (first === null) return null;
  // `null`: every sent dish was served (or only a bar's went); `ready`: all marked Listo.
  const wait = kitchenWaitOf([order], nowMs, options);
  return {
    minutes: minutesSince(new Date(first).toISOString(), nowMs),
    late: wait === null || wait.state === 'ready',
  };
}

/** What one tap on "Mandar N en espera" sends: per order, its held dishes that can go. */
export interface HeldSend {
  orderId: string;
  lineIds: string[];
  /** Plates, as the tile counts them. */
  plates: number;
}

/**
 * The held dishes of the orders whose sent dishes are all done. A dish that ran out (its menu
 * item is in `soldOut`) never goes (#1623).
 */
export function heldSendTargets(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions = {},
  soldOut: ReadonlySet<string> = new Set(),
): HeldSend[] {
  const found: HeldSend[] = [];
  for (const order of orders) {
    if (heldAgeOf(order, nowMs, options)?.late !== true) continue;
    const lines = waitingLines(order).filter((line) => !soldOut.has(line.menu_item_id));
    if (lines.length === 0) continue;
    found.push({ orderId: order.id, lineIds: lines.map((l) => l.id), plates: platesIn(lines) });
  }
  return found;
}
