import type { Order } from '@tamal/api-client';
import { browserKeyValue, type KeyValue } from '../print/config';

/**
 * TM-2089: the `table_allergy_cleared` events this tablet made after a send, whose correction slip
 * has not come out yet. The slip waits for the server to answer the clear (it counts only then),
 * and the event leaves the list before it is printed, so a reload never prints one twice. Kept in
 * the tablet's own storage like `pickupOwed`.
 */
const KEY = 'tamal.allergy.clear.owed';

export function readAllergyOwed(store: KeyValue = browserKeyValue()): Set<string> {
  try {
    const parsed: unknown = JSON.parse(store.get(KEY) ?? '[]');
    return new Set(
      Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [],
    );
  } catch {
    return new Set();
  }
}

function write(owed: ReadonlySet<string>, store: KeyValue): void {
  store.set(KEY, JSON.stringify([...owed]));
}

export function addAllergyOwed(
  eventIds: readonly string[],
  store: KeyValue = browserKeyValue(),
): void {
  if (eventIds.length === 0) return;
  write(new Set([...readAllergyOwed(store), ...eventIds]), store);
}

export function removeAllergyOwed(eventId: string, store: KeyValue = browserKeyValue()): void {
  const owed = readAllergyOwed(store);
  if (owed.delete(eventId)) write(owed, store);
}

/** The order holds this clear counting: the server did not mark it, or a manager vouched for it. */
export function clearCounts(order: Pick<Order, 'events'>, eventId: string): boolean {
  const events = order.events ?? [];
  const clear = events.find((e) => e.id === eventId && e.kind === 'table_allergy_cleared');
  if (clear === undefined) return false;
  if (clear.unproven !== true) return true;
  return events.some(
    (e) => e.kind === 'event_vouched' && e.unproven !== true && e.data?.event_id === eventId,
  );
}

/** The owed clears whose order holds them counting now: their slips are due. */
export function dueClears(
  orders: readonly Order[],
  owed: ReadonlySet<string>,
): { orderId: string; eventId: string }[] {
  const due: { orderId: string; eventId: string }[] = [];
  for (const order of orders) {
    if (order.status === 'cancelled') continue;
    for (const eventId of owed)
      if (clearCounts(order, eventId)) due.push({ orderId: order.id, eventId });
  }
  return due;
}

/** Owed ids no live order holds any more (cancelled, or not on this tablet): off the list. */
export function staleClears(orders: readonly Order[], owed: ReadonlySet<string>): string[] {
  const live = new Set<string>();
  for (const order of orders) {
    if (order.status === 'cancelled') continue;
    for (const event of order.events ?? []) {
      if (event.kind === 'table_allergy_cleared') live.add(event.id);
    }
  }
  return [...owed].filter((eventId) => !live.has(eventId));
}
