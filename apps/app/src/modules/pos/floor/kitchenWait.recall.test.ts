import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf, servedTargets } from './kitchenWait';
import { takeoutKitchen, takeoutsReadyFirst } from './takeoutCard';

/**
 * #1658 (proposed, recommended default, waiter loop r20): "Volver a cocina" (a `kitchen_recalled`
 * naming the "Listo") takes "Lista para servir" off the table's tile and "Lista" off a take-out
 * card, and the wait counts from the dish's send time again. A served mark stays as it was.
 * Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const SUPPORT = id(313);
const STAFF = new Map([
  [COOK, true],
  [SUPPORT, false],
]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8300 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1)] });
const ready = ev('kitchen_ready', 12, { station_id: KITCHEN, line_ids: [line(1)] });
const recall = (by = COOK, unproven = false): OrderEvent => ({
  ...ev('kitchen_recalled', 14, { station_id: KITCHEN, event_ids: [ready.id] }, by),
  ...(unproven ? { unproven } : {}),
});
const served = ev('served', 13, { line_ids: [line(1)] });

function orderOf(events: OrderEvent[], channel: Order['channel'] = 'dine_in'): Order {
  const lines = [lineOf(1, 'Plato 1', 5000, { sent_at: at(5) })];
  return { ...openOrderOf(1, { lines, channel }), events };
}

const now = T0_MS + 20 * MINUTE;
const options = { stations: STATIONS, kitchen: STAFF };
const tile = (order: Order) => kitchenWaitOf([order], now, options);

describe('a recalled "Listo" on the floor (#1658)', () => {
  it('the tile is ready before the recall and waits again from the send time after it', () => {
    expect(tile(orderOf([sent, ready]))).toEqual({ state: 'ready' });
    for (const events of [
      [sent, ready, recall()],
      [recall(), sent, ready],
    ]) {
      expect(tile(orderOf(events))).toEqual({ state: 'waiting', minutes: 15, slow: true });
      expect(servedTargets([orderOf(events)], now, STATIONS, STAFF)).toEqual([]);
    }
  });

  it('a recall by a person without pos.kitchen, or one the server could not prove, changes nothing', () => {
    expect(tile(orderOf([sent, ready, recall(SUPPORT)]))).toEqual({ state: 'ready' });
    expect(tile(orderOf([sent, ready, recall(COOK, true)]))).toEqual({ state: 'ready' });
  });

  it('a dish already served stays served: the tile has nothing to say', () => {
    expect(tile(orderOf([sent, ready, served, recall()]))).toBeNull();
  });

  it('a take-out card drops "Lista" and no longer comes first', () => {
    const takeout = orderOf([sent, ready, recall()], 'takeout');
    expect(takeoutKitchen(takeout, now, options)?.state).toBe('waiting');
    // Opened earlier: first in the floor's own order while neither is ready.
    const other = { ...openOrderOf(2, { channel: 'takeout', minutes: -5 }), events: [] };
    expect(takeoutKitchen(orderOf([sent, ready], 'takeout'), now, options)?.state).toBe('ready');
    const cooking = orderOf([sent], 'takeout');
    const ids = (orders: Order[]) =>
      takeoutsReadyFirst(orders, now, options).ordered.map((o) => o.id);
    expect(ids([other, cooking])).toEqual([other.id, takeout.id]);
    expect(ids([other, orderOf([sent, ready], 'takeout')])).toEqual([takeout.id, other.id]);
    expect(ids([other, takeout])).toEqual([other.id, takeout.id]);
  });
});
