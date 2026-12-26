import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { MINUTE, T0_MS } from '../modules/pos/floor/orders.testing';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { doubtfulOf, kitchenTickets, recordEventVouched } from './kitchenDocs';
import { type Actor, addLine, openOrder } from './orderDocs';

/**
 * #1580 (proposed, recommended default): a Cocina ticket says which of its kitchen events the
 * server could not prove (`doubtful`), so a manager can vouch for one with their PIN; once the
 * vouch is on the order the event counts again and the ticket reads as if it was proven. The
 * vouch is a new event added by id; nothing is rewritten. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const COCINA = id(700);
const STATIONS = [{ id: COCINA, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const MANAGER = id(320);
const STAFF = new Map([[COOK, true]]);
const DISH = id(901);

const ev = (n: number, kind: string, minutes: number, unproven?: boolean): OrderEvent =>
  ({
    id: id(8300 + n),
    kind,
    at: at(minutes),
    by: COOK,
    device_id: id(900),
    data: { station_id: COCINA, line_ids: [DISH] },
    ...(unproven === undefined ? {} : { unproven }),
  }) as OrderEvent;

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const WAITER: Actor = { by: id(300), deviceId: id(900), now: T0_MS };

/** A real order (so a new fact can be saved on it) with one dish marked "Alergia", sent. */
function orderOf(events: OrderEvent[]): Order {
  const open = addLine(
    openOrder({ location: LOCATION, folio: 'A-0001', table: null }, WAITER),
    { item: PASTOR },
    {
      ...WAITER,
      now: T0_MS + 1000,
    },
  );
  const lines = (open.lines ?? []).map((line) => ({
    ...line,
    id: DISH,
    sent_at: at(5),
    allergy: { allergens: ['peanut' as const], other: false },
  }));
  return { ...open, lines, events: [ev(0, 'sent', 5), ...events] };
}
const now = T0_MS + 20 * MINUTE;
const tickets = (order: Order) => kitchenTickets([order], STATIONS, COCINA, now, STAFF);
const ACTOR = { by: COOK, deviceId: id(900), now: T0_MS + 30 * MINUTE };

describe('a Cocina ticket with an event the server could not prove', () => {
  it('shows it back and says which, a marked "Revisado" too', () => {
    const ready = ev(1, 'kitchen_ready', 12, true);
    const check = ev(2, 'allergy_checked', 11, true);
    const [ticket] = tickets(orderOf([ready, check]));
    expect(ticket?.allergyChecked).toBe(false);
    expect(ticket?.doubtful).toEqual([
      { eventId: ready.id, kind: 'kitchen_ready', by: COOK },
      { eventId: check.id, kind: 'allergy_checked', by: COOK },
    ]);
    // A proven one is no doubt.
    expect(tickets(orderOf([ev(3, 'allergy_checked', 11)]))[0]?.doubtful).toEqual([]);
  });

  it('a manager vouch is one new event that names it and carries the proof', () => {
    const ready = ev(1, 'kitchen_ready', 12, true);
    const order = orderOf([ready]);
    const vouched = recordEventVouched(
      order,
      { eventId: ready.id, authorizedBy: MANAGER, authorizationProof: 'proof', vouchId: id(8399) },
      ACTOR,
    );
    const added = vouched.events?.slice(order.events?.length);
    expect(added).toEqual([
      expect.objectContaining({
        id: id(8399),
        kind: 'event_vouched',
        by: COOK,
        authorized_by: MANAGER,
        authorization_proof: 'proof',
        data: { event_id: ready.id, cycle: 0 },
      }),
    ]);
    expect(vouched.events?.find((e) => e.id === ready.id)?.unproven).toBe(true);
    // The ticket's "Listo" counts again: it leaves Cocina.
    expect(tickets(vouched)).toEqual([]);
  });

  it('a vouched "Revisado" checks the dish, and no doubt is left', () => {
    const check = ev(2, 'allergy_checked', 11, true);
    const order = recordEventVouched(
      orderOf([check]),
      { eventId: check.id, authorizedBy: MANAGER, authorizationProof: 'p', vouchId: id(8398) },
      ACTOR,
    );
    const [ticket] = tickets(order);
    expect(ticket?.allergyChecked).toBe(true);
    expect(ticket?.doubtful).toEqual([]);
    expect(doubtfulOf(order, [DISH], [DISH], STAFF)).toEqual([]);
  });

  it('offers no vouch that could not make the event count', () => {
    const ready = ev(1, 'kitchen_ready', 12, true);
    const check = ev(2, 'allergy_checked', 11, true);
    const order = orderOf([ready, check]);
    // The person is on the list without `pos.kitchen`: neither would count once vouched.
    expect(doubtfulOf(order, [DISH], [DISH], new Map([[COOK, false]]))).toEqual([]);
    // A person the list no longer has: a "Listo" would count, a "Revisado" would not (#1571).
    expect(doubtfulOf(order, [DISH], [DISH], new Map())).toEqual([
      { eventId: ready.id, kind: 'kitchen_ready', by: COOK },
    ]);
  });
});
