import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { bySend, ticketLines } from '../../../local/firstSends';
import { stationOf } from '../../../local/kitchenDocs';
import type { Floor } from '../../../local/queries';

/**
 * TM-2126 (proposed, recommended default, waiter loop r122): this tablet's "Enviar" named dishes
 * another tablet had already sent (both tapped before either pulled the other's). Cocina draws
 * them once, from the earlier send (`firstSends.ts`); this tablet says so once, when a pull
 * brings that earlier send: "Mesa 6: Ana ya envió esto."
 */

/** Only a send of this tablet's last minutes is news: an old one is history, never told. */
export const SENT_TWICE_WINDOW_MS = 10 * 60_000;

export interface SentTwice {
  /** The send of this tablet that drew less than it named. */
  eventId: string;
  /** The table of the order, null for one with no table. */
  tableId: string | null;
  /** Who made the earlier send that drew the dish. */
  by: string;
}

/**
 * This tablet's sends (`deviceId`) of the last `SENT_TWICE_WINDOW_MS` (`nowMs` on the stamping
 * clock, as its own events are: `stampNow()`) whose dishes, some or all, an earlier send of another device drew, and that `told`
 * does not hold yet. `told` gets every send judged that way, so each is said once.
 */
export function sentTwiceByOthers(
  orders: readonly { order: Order; tableId: string | null }[],
  stations: readonly Station[],
  deviceId: string | null,
  nowMs: number,
  told: Set<string>,
): SentTwice[] {
  if (deviceId === null) return [];
  const found: SentTwice[] = [];
  for (const { order, tableId } of orders) {
    const mine: OrderEvent[] = (order.events ?? []).filter(
      (event) =>
        event.kind === 'sent' &&
        event.device_id === deviceId &&
        !told.has(event.id) &&
        nowMs - Date.parse(event.at) <= SENT_TWICE_WINDOW_MS,
    );
    if (mine.length === 0) continue;
    const station = (event: OrderEvent) => stationOf(event, stations);
    const drawn = ticketLines(order, station);
    const sends = (order.events ?? []).filter((event) => event.kind === 'sent').sort(bySend);
    for (const event of mine) {
      const own = new Set(drawn.get(event.id) ?? []);
      const listed: unknown = event.data?.line_ids;
      const lost = Array.isArray(listed)
        ? listed.find((id): id is string => typeof id === 'string' && !own.has(id))
        : undefined;
      if (lost === undefined) continue;
      const first: OrderEvent | undefined = sends.find(
        (other) =>
          other.id !== event.id &&
          station(other) === station(event) &&
          (drawn.get(other.id) ?? []).includes(lost),
      );
      if (first === undefined) continue;
      told.add(event.id);
      if (first.device_id === deviceId) continue;
      found.push({ eventId: event.id, tableId, by: first.by });
    }
  }
  return found;
}

/** The floor's orders with their tables, the ones with no table last. */
export function floorOrders(floor: Floor): { order: Order; tableId: string | null }[] {
  return [
    ...floor.areas.flatMap((area) =>
      area.tables.flatMap((each) =>
        each.orders.map((order) => ({ order, tableId: each.table.id })),
      ),
    ),
    ...floor.elsewhere.map((order) => ({ order, tableId: null })),
  ];
}

/** "Ana", from "Ana López": the first name only. */
export function firstName(name: string | null | undefined): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first === undefined || first === '' ? null : first;
}
