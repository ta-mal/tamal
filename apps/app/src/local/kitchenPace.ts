import type { Order, Station } from '@tamal/api-client';
import type { KitchenStaff } from '../modules/pos/order/allergy';
import { KITCHEN_SLOW_MIN, kitchenTickets, minutesSince } from './kitchenDocs';
import { readyTickets } from './kitchenListas';

/**
 * #1915 (proposed, recommended default, waiter loop r72): the kitchen's pace for a manager. A
 * ticket of a station of kind kitchen still open is "atrasada" from the tiles' slow mark
 * (`KITCHEN_SLOW_MIN`, 10 minutes), the same age Cocina reads (so a REHACER keeps its age, #1896).
 * The average is the time from "Enviar" to "Listo" of the tickets marked Listo in the last
 * `PACE_MINUTES`. Both read the sent and "Listo" facts already on the tablet; nothing here reads
 * a clock but the one it is given.
 */

/** How far back a "Listo" counts toward the average: a rush shows in the last hour. */
export const PACE_MINUTES = 60;

export interface KitchenPace {
  /** Open tickets of the kitchen stations. */
  open: number;
  /** Of them, the ones sent `KITCHEN_SLOW_MIN` minutes ago or more. */
  late: number;
  /** Tickets marked Listo in the last `PACE_MINUTES`. */
  done: number;
  /** Their average minutes from send to Listo, rounded; null when none. */
  averageMin: number | null;
}

/** One ticket sent at `sentAt` is late, by the rule Cocina and the tiles use. */
export const isLate = (sentAt: string, nowMs: number): boolean =>
  minutesSince(sentAt, nowMs) >= KITCHEN_SLOW_MIN;

export function kitchenPaceOf(
  orders: readonly Order[],
  stations: readonly Station[],
  nowMs: number,
  kitchen: KitchenStaff,
  weightItems: ReadonlySet<string> = new Set(),
  serverNowMs: number = nowMs,
): KitchenPace {
  let open = 0;
  let late = 0;
  const took: number[] = [];
  for (const station of stations) {
    if (station.kind !== 'kitchen') continue;
    for (const ticket of kitchenTickets(
      orders,
      stations,
      station.id,
      nowMs,
      kitchen,
      weightItems,
      new Set(),
      serverNowMs,
    )) {
      open += 1;
      if (isLate(ticket.sentAt, nowMs)) late += 1;
    }
    for (const row of readyTickets(
      orders,
      stations,
      station.id,
      nowMs,
      kitchen,
      weightItems,
      serverNowMs,
      PACE_MINUTES,
    )) {
      // A REHACER keeps no send time of its own and a replaced ticket was never cooked.
      if (row.remake || row.replaced) continue;
      const minutes = (Date.parse(row.readyAt) - Date.parse(row.sentAt)) / 60_000;
      if (Number.isFinite(minutes) && minutes >= 0) took.push(minutes);
    }
  }
  const averageMin =
    took.length === 0 ? null : Math.round(took.reduce((sum, m) => sum + m, 0) / took.length);
  return { open, late, done: took.length, averageMin };
}

/** One request to show only the late tickets, made on Mesas and taken when Cocina opens. */
let asked = false;
export const lateAsk = {
  ask: (): void => {
    asked = true;
  },
  take: (): boolean => {
    const was = asked;
    asked = false;
    return was;
  },
};
