import type { Order } from '@tamal/api-client';
import { minutesSince } from '../../../local/kitchenDocs';
import { type KitchenWaitOptions, waitingTickets } from './kitchenWait';

/**
 * TM-2309 (proposed, recommended default, blind loop r163): how long a finished order has waited
 * on the pass. It counts from the last dish's "Listo", the time its counted `kitchen_ready` event
 * carries (stamped on the server's clock, TM-2153), never this tablet's clock alone: the `nowMs`
 * it is given is the floor's own, on that same clock, and a wrong clock is the banner's business.
 * Display only: nothing here changes what is ready, served or charged.
 */

/** A bag or a table ready this many minutes turns amber ("se enfría"; proposed). */
export const READY_LATE_MIN = 10;

export interface ReadyAge {
  /** Whole minutes since the last dish was marked Listo; never negative. */
  minutes: number;
  /** At or past READY_LATE_MIN: the pill turns amber. */
  late: boolean;
}

/**
 * When the last dish of these orders was marked Listo (ms), for the orders whose every dish that
 * is out is Listo; null when something is still cooking, nothing is out, or no "Listo" time reads.
 */
export function readyAtOf(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions = {},
): number | null {
  const tickets = waitingTickets(orders, nowMs, options);
  if (tickets.length === 0 || tickets.some((ticket) => !ticket.ready)) return null;
  let last: number | null = null;
  for (const { readyAt } of tickets) {
    if (readyAt !== null) last = last === null ? readyAt : Math.max(last, readyAt);
  }
  return last;
}

/** The age of a finished order (`readyAtOf`), or null. */
export function readyAgeOf(
  orders: readonly Order[],
  nowMs: number,
  options: KitchenWaitOptions = {},
): ReadyAge | null {
  const at = readyAtOf(orders, nowMs, options);
  if (at === null) return null;
  const minutes = minutesSince(new Date(at).toISOString(), nowMs);
  return { minutes, late: minutes >= READY_LATE_MIN };
}
