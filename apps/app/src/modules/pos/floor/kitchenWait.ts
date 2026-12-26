import type { Order } from '@tamal/api-client';
import { KITCHEN_HOURS, KITCHEN_SLOW_MIN, minutesSince } from '../../../local/kitchenDocs';
import { liveLineIds } from '../../../local/orderDocs';

/**
 * #1541: what a table's tile says about its food. The clock of a table with food in the kitchen
 * counts from when the oldest dish still not marked "Listo" was sent, not from when the table
 * opened; once the kitchen has marked every sent dish the tile says so instead. It reads the
 * same facts as the Cocina screen (the order's `sent` and `kitchen_ready` events), so a tile and
 * a ticket always agree. Nothing here reads a clock but the one it is given.
 */

export { KITCHEN_SLOW_MIN };

export type KitchenWait =
  /** Food is in the kitchen: whole minutes since the oldest dish still waiting was sent. */
  | { state: 'waiting'; minutes: number; slow: boolean }
  /** Every dish that was sent has its "Listo". */
  | { state: 'ready' };

/** The ids the kitchen has marked ready on this order. */
function readyIds(order: Order): Set<string> {
  const ready = new Set<string>();
  for (const event of order.events ?? []) {
    if (event.kind !== 'kitchen_ready') continue;
    const ids = event.data?.line_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') ready.add(id);
  }
  return ready;
}

/**
 * The kitchen's state for the orders of one table, or null when no dish is out (nothing sent, or
 * what was sent is voided or older than a shift, which Cocina no longer lists either).
 */
// TODO: #1543 a served mark ends "ready"; only kitchen-kind stations should count here.
export function kitchenWaitOf(orders: readonly Order[], nowMs: number): KitchenWait | null {
  const since = nowMs - KITCHEN_HOURS * 3600_000;
  let oldest: number | null = null;
  let any = false;
  for (const order of orders) {
    const ready = readyIds(order);
    const byId = new Map((order.lines ?? []).map((line) => [line.id, line] as const));
    for (const event of order.events ?? []) {
      if (event.kind !== 'sent' || Date.parse(event.at) < since) continue;
      const listed = event.data?.line_ids;
      const ids = Array.isArray(listed)
        ? listed.filter((id): id is string => typeof id === 'string')
        : [];
      if (ids.length === 0) continue;
      const live = [...liveLineIds(order, ids)]
        .map((id) => byId.get(id))
        .filter((line) => line !== undefined && line.void == null);
      // Nothing of this ticket stands on the order any more: the kitchen waits for nothing.
      if (live.length === 0) continue;
      any = true;
      if (ids.every((id) => ready.has(id))) continue;
      // The line's own `sent_at` is the truth; the event's time stands in when it is missing.
      const sentAt = live.reduce(
        (least, line) => Math.min(least, Date.parse(line?.sent_at ?? event.at)),
        Date.parse(event.at),
      );
      oldest = oldest === null ? sentAt : Math.min(oldest, sentAt);
    }
  }
  if (!any) return null;
  if (oldest === null) return { state: 'ready' };
  const minutes = minutesSince(new Date(oldest).toISOString(), nowMs);
  return { state: 'waiting', minutes, slow: minutes >= KITCHEN_SLOW_MIN };
}
