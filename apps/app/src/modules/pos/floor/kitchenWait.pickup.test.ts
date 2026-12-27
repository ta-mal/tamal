import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { KITCHEN_LEAD_MS } from '../../../local/pickup';
import { kitchenWaitOf } from './kitchenWait';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';

// #1649: a take-out for later is "Programado" while held; once it left the hold its wait counts
// from then, never from the Enviar of an hour before.

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const options = { stations: STATIONS };

/** Sent at minute 5 for a pickup at `pickupMinute` (server reading), or one with no pickup. */
function sentTakeout(pickupMinute: number | null, extra: Partial<Order> = {}): Order {
  const line = lineOf(1, 'Gringa', 8500, { sent_at: at(5) });
  const sent = {
    id: id(8300),
    kind: 'sent',
    at: at(5),
    by: id(300),
    data: { station_id: KITCHEN, line_ids: [line.id] },
  } as unknown as OrderEvent;
  return {
    ...openOrderOf(1, { channel: 'takeout', lines: [line] }),
    events: [sent],
    ...(pickupMinute === null
      ? {}
      : { pickup_at: at(pickupMinute), pickup_due_at: at(pickupMinute) }),
    ...extra,
  };
}

describe('the kitchen state of a take-out for later (#1649)', () => {
  it('is held until 15 minutes before the pickup', () => {
    const order = sentTakeout(90);
    const fire = T0_MS + 90 * MINUTE - KITCHEN_LEAD_MS;
    expect(kitchenWaitOf([order], T0_MS + 20 * MINUTE, options)).toEqual({ state: 'held' });
    expect(kitchenWaitOf([order], fire - 1, options)).toEqual({ state: 'held' });
    expect(kitchenWaitOf([order], fire, options)?.state).toBe('waiting');
  });

  it('is held while the server has not answered for the time, and after "Mandar ya" is not', () => {
    const unsynced = sentTakeout(90, { pickup_due_at: null });
    expect(kitchenWaitOf([unsynced], T0_MS + 600 * MINUTE, options)).toEqual({ state: 'held' });
    const fired = {
      ...unsynced,
      events: [
        ...(unsynced.events ?? []),
        { id: id(8301), kind: 'kitchen_fired', at: at(30), by: id(300), data: {} } as OrderEvent,
      ],
    };
    expect(kitchenWaitOf([fired], T0_MS + 40 * MINUTE, options)).toMatchObject({
      state: 'waiting',
      minutes: 10,
    });
  });

  it('counts the wait from the fire time, not from the Enviar', () => {
    const order = sentTakeout(90);
    const wait = kitchenWaitOf([order], T0_MS + 80 * MINUTE, options);
    expect(wait).toMatchObject({ state: 'waiting', minutes: 5 });
  });

  it('an order with no pickup time reads as before', () => {
    expect(kitchenWaitOf([sentTakeout(null)], T0_MS + 20 * MINUTE, options)).toMatchObject({
      state: 'waiting',
      minutes: 15,
    });
  });
});
