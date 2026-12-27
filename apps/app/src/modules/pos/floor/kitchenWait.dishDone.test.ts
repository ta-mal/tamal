import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf, servedTargets } from './kitchenWait';

/**
 * #1712 (proposed, recommended default "listo-por-platillo", waiter loop r28): the cook marks
 * dishes done one by one. While some, not all, are done the table's tile says "2 de 3 listos"
 * (plates: a line of 2 Gringas counts 2) and keeps the wait; "Lista para servir" only once every
 * dish is done. Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8700 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1), line(2)] });
const gringas = ev('kitchen_ready', 12, { station_id: KITCHEN, line_ids: [line(1)] });
const pastor = ev('kitchen_ready', 14, { station_id: KITCHEN, line_ids: [line(2)] });

function orderOf(events: OrderEvent[]): Order {
  const lines = [
    lineOf(1, 'Gringa', 6500, { qty: '2' as unknown as OrderLine['qty'], sent_at: at(5) }),
    lineOf(2, 'Taco al pastor', 2500, { sent_at: at(5) }),
  ];
  return { ...openOrderOf(1, { lines }), events };
}

const now = T0_MS + 20 * MINUTE;
const options = { stations: STATIONS, kitchen: STAFF };
const tile = (order: Order) => kitchenWaitOf([order], now, options);

describe('the tile while some dishes are done (#1712)', () => {
  it('says 2 de 3 listos once the 2 Gringas are done, and keeps the wait', () => {
    expect(tile(orderOf([sent, gringas]))).toEqual({
      state: 'waiting',
      minutes: 15,
      slow: true,
      done: { ready: 2, total: 3 },
    });
    // No "Lista para servir" yet: nothing to mark served.
    expect(servedTargets([orderOf([sent, gringas])], now, STATIONS, STAFF)).toEqual([]);
  });

  it('nothing done yet: no count', () => {
    expect(tile(orderOf([sent]))).toEqual({ state: 'waiting', minutes: 15, slow: true });
  });

  it('every dish done one by one: Lista para servir, in any order of arrival', () => {
    expect(tile(orderOf([sent, gringas, pastor]))).toEqual({ state: 'ready' });
    expect(tile(orderOf([pastor, gringas, sent]))).toEqual({ state: 'ready' });
  });

  it('a dish taken back (line_ids) brings the count back', () => {
    const back = ev('kitchen_recalled', 16, {
      station_id: KITCHEN,
      event_ids: [gringas.id],
      line_ids: [line(1)],
    });
    expect(tile(orderOf([sent, gringas, pastor, back]))).toEqual({
      state: 'waiting',
      minutes: 15,
      slow: true,
      done: { ready: 1, total: 3 },
    });
  });
});
