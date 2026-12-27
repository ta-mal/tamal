import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { KITCHEN_LEAD_MS } from './pickup';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, sendLines } from './orderDocs';
import {
  dueToPrint,
  heldOrders,
  pickupClock,
  scheduledText,
  staleOwed,
  waitingSince,
  wallTimeToMs,
} from './pickupView';
import { recordKitchenFired, setPickup } from './pickupDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const DEVICE = id(900);
const by = (offset = 0, deviceId = DEVICE): Actor => ({ by: id(300), deviceId, now: T + offset });
const PICKUP = '2026-12-13T19:40:00.000Z'; // 13:40 in Mexico City
const DUE_MS = Date.parse(PICKUP);

/** A take-out sent at T+1 min for 13:40, with the server's reading `due` (null: not synced). */
function sentFor(due: string | null, extra: Partial<Order> = {}): Order {
  let order = openOrder(
    { location: LOCATION, folio: 'A-0001', table: null, channel: 'takeout' },
    by(),
  );
  order = addLine(order, { item: PASTOR, qty: 2 }, by(10));
  order = setPickup(order, PICKUP, by(20));
  const lineIds = (order.lines ?? []).map((line) => line.id);
  order = sendLines(order, lineIds, null, by(60_000));
  return { ...order, pickup_due_at: due, ...extra };
}
const sentEventId = (order: Order) => (order.events ?? []).find((e) => e.kind === 'sent')?.id ?? '';

describe('a time of today the cashier typed (#1649)', () => {
  const zone = 'America/Mexico_City';
  // 2026-12-13 12:00 in Mexico City (UTC-6).
  const NOON = Date.parse('2026-12-13T18:00:00Z');

  it('is that wall time today in the location zone', () => {
    expect(wallTimeToMs('13:40', NOON, zone)).toBe(Date.parse('2026-12-13T19:40:00Z'));
    expect(wallTimeToMs('00:05', NOON, zone)).toBe(Date.parse('2026-12-13T06:05:00Z'));
    expect(wallTimeToMs('23:59', NOON, zone)).toBe(Date.parse('2026-12-14T05:59:00Z'));
  });

  it('is today by the location, not by UTC', () => {
    // 20:00 in Mexico City is already the 14th in UTC.
    const night = Date.parse('2026-12-14T02:00:00Z');
    expect(wallTimeToMs('21:30', night, zone)).toBe(Date.parse('2026-12-14T03:30:00Z'));
  });

  it('refuses text that is no time', () => {
    expect(wallTimeToMs('', NOON, zone)).toBeNull();
    expect(wallTimeToMs('25:00', NOON, zone)).toBeNull();
    expect(wallTimeToMs('12:61', NOON, zone)).toBeNull();
    expect(wallTimeToMs('noon', NOON, zone)).toBeNull();
  });
});

describe('the pickup time as people read it (#1649)', () => {
  it('reads "13:40" on the location clock, from the server reading when it has one', () => {
    expect(pickupClock(sentFor(null), 'America/Mexico_City')).toBe('13:40');
    expect(pickupClock(sentFor('2026-12-13T19:45:00Z'), 'America/Mexico_City')).toBe('13:45');
    expect(pickupClock({ ...sentFor(null), pickup_at: null }, 'America/Mexico_City')).toBeNull();
  });

  it('says when it goes to the kitchen, or that it waits for the sync', () => {
    expect(scheduledText(sentFor(PICKUP), 'America/Mexico_City')).toBe(
      'Programado: sale a cocina a las 13:25',
    );
    expect(scheduledText(sentFor(null), 'America/Mexico_City')).toBe(
      'Programado para las 13:40: sale a cocina 15 min antes',
    );
  });
});

describe('Programados (#1649)', () => {
  const NOW = DUE_MS - 60 * 60_000;

  it('lists held orders by pickup time, with the fire time or null before the sync', () => {
    const late = sentFor(PICKUP);
    const early = {
      ...sentFor('2026-12-13T19:10:00Z'),
      id: id(777),
      pickup_at: '2026-12-13T19:10:00.000Z',
    };
    const unsynced = { ...sentFor(null), id: id(778), pickup_at: '2026-12-13T20:00:00.000Z' };
    const rows = heldOrders([late, early, unsynced], NOW);
    expect(rows.map((row) => row.order.id)).toEqual([early.id, late.id, unsynced.id]);
    expect(rows[0]?.fireAtMs).toBe(Date.parse('2026-12-13T19:10:00Z') - KITCHEN_LEAD_MS);
    expect(rows[2]?.fireAtMs).toBeNull();
    expect(rows[0]?.dishes).toBe(1);
  });

  it('drops an order that was fired, whose time came, with no pickup or nothing sent', () => {
    const order = sentFor(PICKUP);
    expect(heldOrders([recordKitchenFired(order, by(120_000))], NOW)).toEqual([]);
    expect(heldOrders([order], DUE_MS - KITCHEN_LEAD_MS)).toEqual([]);
    expect(heldOrders([{ ...order, pickup_at: null }], NOW)).toEqual([]);
    expect(heldOrders([{ ...order, status: 'cancelled' }], NOW)).toEqual([]);
    const unsent = {
      ...order,
      lines: (order.lines ?? []).map((line) => ({ ...line, sent_at: null })),
    };
    expect(heldOrders([unsent], NOW)).toEqual([]);
  });
});

describe('what prints now (#1649)', () => {
  const owedOf = (order: Order) => new Set([sentEventId(order)]);
  const AFTER = DUE_MS - KITCHEN_LEAD_MS + 1000;

  it('prints a held send of this device once its time has come', () => {
    const order = sentFor(PICKUP);
    expect(dueToPrint([order], owedOf(order), DEVICE, AFTER)).toEqual([
      { orderId: order.id, eventId: sentEventId(order) },
    ]);
  });

  it('waits while it is held, and for a "Mandar ya" prints at once', () => {
    const order = sentFor(PICKUP);
    expect(dueToPrint([order], owedOf(order), DEVICE, AFTER - 5000)).toEqual([]);
    const fired = recordKitchenFired(order, by(120_000));
    expect(dueToPrint([fired], owedOf(fired), DEVICE, AFTER - 5000)).toHaveLength(1);
  });

  it('skips what another device sent, what is not owed, and what is not for later', () => {
    const order = sentFor(PICKUP);
    expect(dueToPrint([order], owedOf(order), id(901), AFTER)).toEqual([]);
    expect(dueToPrint([order], new Set(), DEVICE, AFTER)).toEqual([]);
    expect(dueToPrint([{ ...order, status: 'cancelled' }], owedOf(order), DEVICE, AFTER)).toEqual(
      [],
    );
  });

  it('prints a held send whose pickup time was switched to "Ahora" (no pickup time)', () => {
    const order = sentFor(PICKUP);
    const now = { ...order, pickup_at: null, pickup_due_at: null };
    expect(dueToPrint([now], owedOf(order), DEVICE, DUE_MS - 3_600_000)).toEqual([
      { orderId: order.id, eventId: sentEventId(order) },
    ]);
  });

  it('drops what can never print: a cancelled order or one that is not known', () => {
    const order = sentFor(PICKUP);
    const owed = new Set([sentEventId(order), 'ghost']);
    expect(staleOwed([{ ...order, status: 'cancelled' }], owed).sort()).toEqual(
      [sentEventId(order), 'ghost'].sort(),
    );
    expect(staleOwed([order], owed)).toEqual(['ghost']);
  });

  it('never prints a send the kitchen has no time for before the sync gave one', () => {
    const order = sentFor(null);
    expect(dueToPrint([order], owedOf(order), DEVICE, AFTER)).toEqual([]);
  });
});

describe('the wait of a ticket for later starts when it left the hold (#1649)', () => {
  it('is the fire time, never the Enviar', () => {
    const order = sentFor(PICKUP);
    const sentAt = (order.events ?? []).find((e) => e.kind === 'sent')?.at ?? '';
    expect(waitingSince(order, sentAt)).toBe(new Date(DUE_MS - KITCHEN_LEAD_MS).toISOString());
  });

  it('is the "Mandar ya" when that came first, and the Enviar when it came last', () => {
    const order = sentFor(PICKUP);
    const sentAt = (order.events ?? []).find((e) => e.kind === 'sent')?.at ?? '';
    const fired = recordKitchenFired(order, by(300_000));
    const firedAt = (fired.events ?? []).find((e) => e.kind === 'kitchen_fired')?.at ?? '';
    expect(waitingSince(fired, sentAt)).toBe(firedAt);
    // Sent after the fire time (a dish added late): the Enviar.
    expect(waitingSince(order, '2026-12-13T19:30:00.000Z')).toBe('2026-12-13T19:30:00.000Z');
  });

  it('is the Enviar for an order with no pickup time', () => {
    const order = { ...sentFor(PICKUP), pickup_at: null };
    expect(waitingSince(order, '2026-12-13T18:01:00.000Z')).toBe('2026-12-13T18:01:00.000Z');
  });
});
