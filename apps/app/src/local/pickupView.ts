import type { Order } from '@tamal/api-client';
import { counts } from '@tamal/money';
import { S } from '../strings';
import { clockOf } from '../modules/pos/order/clock';
import { firedEarly, fireAtMs, heldFromKitchen, pickupMs } from './pickup';

/**
 * #1649 (proposed, recommended default "para-cuando"): what the screens and the printer read of a
 * take-out for later. Pure functions: every clock comes in as an argument.
 */

const P = S.pos.orderScreen.pickup;

/** "13:40": when the guest comes, on the location's clock; null when the order has no time. */
export function pickupClock(
  order: Pick<Order, 'pickup_at' | 'pickup_due_at'>,
  timeZone: string | null,
): string | null {
  if (order.pickup_at == null) return null;
  const ms = pickupMs(order);
  return ms === null ? null : clockOf(new Date(ms).toISOString(), timeZone);
}

/** The clock parts of an instant in a time zone (year, month, day, hour, minute). */
function partsIn(ms: number, timeZone: string): Record<string, number> {
  const out: Record<string, number> = {};
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(ms));
  for (const part of parts) if (part.type !== 'literal') out[part.type] = Number(part.value);
  return out;
}

/**
 * "13:40" typed for today: that wall time on the location's clock, as an instant (ms), or null
 * when the text is no time. "Today" is the location's day at `nowMs` (the server's clock).
 */
export function wallTimeToMs(text: string, nowMs: number, timeZone: string | null): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = partsIn(nowMs, zone);
  // The wall time read as UTC, then moved by how far the zone is from UTC at that moment.
  const asUtc = Date.UTC(today.year ?? 0, (today.month ?? 1) - 1, today.day ?? 1, hour, minute);
  const there = partsIn(asUtc, zone);
  const shown = Date.UTC(
    there.year ?? 0,
    (there.month ?? 1) - 1,
    there.day ?? 1,
    there.hour ?? 0,
    there.minute ?? 0,
  );
  return asUtc - (shown - asUtc);
}

/** "Sale 13:25" for a held order: when it goes to the kitchen; null before the server answered. */
export function fireClock(order: Order, timeZone: string | null): string | null {
  const fire = fireAtMs(order);
  return fire === null ? null : clockOf(new Date(fire).toISOString(), timeZone);
}

/** What the send says for a held order ("Programado: sale a cocina a las 13:25"). */
export function scheduledText(order: Order, timeZone: string | null): string {
  const fire = fireClock(order, timeZone);
  if (fire !== null) return P.held(fire);
  return P.heldNoFire(pickupClock(order, timeZone) ?? '');
}

/** The dishes the kitchen was sent that count (one per line). */
function sentDishes(order: Order): number {
  return (order.lines ?? []).filter((line) => line.sent_at != null && counts(line)).length;
}

export interface HeldRow {
  orderId: string;
  order: Order;
  /** When the guest comes (ms, server's reading once it has one). */
  pickupMs: number;
  /** When it goes to the kitchen (ms, server's clock); null: the server has not answered yet. */
  fireAtMs: number | null;
  dishes: number;
}

/** The orders waiting in "Programados": sent, with a pickup time, not yet in any kitchen. */
export function heldOrders(orders: readonly Order[], serverNowMs: number): HeldRow[] {
  const rows: HeldRow[] = [];
  for (const order of orders) {
    if (order.status === 'cancelled' || order.pickup_at == null) continue;
    if (!heldFromKitchen(order, serverNowMs)) continue;
    const dishes = sentDishes(order);
    const due = pickupMs(order);
    if (dishes === 0 || due === null) continue;
    rows.push({ orderId: order.id, order, pickupMs: due, fireAtMs: fireAtMs(order), dishes });
  }
  return rows.sort((a, b) => a.pickupMs - b.pickupMs || a.orderId.localeCompare(b.orderId));
}

/** A sent event to print now: the order's and the event's ids. */
export interface DuePrint {
  orderId: string;
  eventId: string;
}

/**
 * The held sends this device still owes a kitchen ticket for and whose time has come (or whose
 * "Mandar ya" was tapped). `owed` is the event ids this device sent while the order was held and
 * has not printed; a send made by another device is that device's to print.
 */
export function dueToPrint(
  orders: readonly Order[],
  owed: ReadonlySet<string>,
  deviceId: string,
  serverNowMs: number,
): DuePrint[] {
  const due: DuePrint[] = [];
  for (const order of orders) {
    // Whatever its pickup time: a held send switched to "Ahora" is no longer held and still owes.
    if (order.status === 'cancelled') continue;
    if (heldFromKitchen(order, serverNowMs)) continue;
    for (const event of order.events ?? []) {
      if (event.kind !== 'sent' || event.device_id !== deviceId || !owed.has(event.id)) continue;
      due.push({ orderId: order.id, eventId: event.id });
    }
  }
  return due;
}

/**
 * Owed event ids that will never print: their order is cancelled, or is not among `orders` (the
 * caller reads them only once the local data is loaded). They leave the owed list unprinted, so it
 * does not grow forever.
 */
export function staleOwed(orders: readonly Order[], owed: ReadonlySet<string>): string[] {
  const live = new Set<string>();
  for (const order of orders) {
    if (order.status === 'cancelled') continue;
    for (const event of order.events ?? []) if (event.kind === 'sent') live.add(event.id);
  }
  return [...owed].filter((eventId) => !live.has(eventId));
}

/**
 * When a ticket of this order starts to wait in the kitchen (ISO): for an order with a pickup
 * time, the later of the Enviar and the instant it left the hold (the earlier of the fire time
 * and a "Mandar ya"); never the original Enviar of a dish held for an hour.
 */
export function waitingSince(order: Order, sentAt: string): string {
  // TODO: #1652 a take-out seated on a table (#1693) left the hold at its `table_changed`: count from there, not the old fire time.
  if (order.pickup_at == null) return sentAt;
  const fired = firedEarly(order)
    ? Math.min(
        ...(order.events ?? [])
          .filter((event) => event.kind === 'kitchen_fired')
          .map((event) => Date.parse(event.at)),
      )
    : null;
  const fire = fireAtMs(order);
  const left = fired !== null && fire !== null ? Math.min(fired, fire) : (fired ?? fire);
  if (left === null || Number.isNaN(left)) return sentAt;
  return Date.parse(sentAt) >= left ? sentAt : new Date(left).toISOString();
}
