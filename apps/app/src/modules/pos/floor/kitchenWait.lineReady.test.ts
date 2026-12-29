import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { readyLineIdsOf } from './kitchenWait';

/**
 * #1916 (proposed, recommended default, waiter loop r73): the order says which sent line the
 * kitchen marked done, from the same facts the tile counts ("1 de 3 listos"). Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8800 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1), line(2), line(3)] });
const done = (n: number, minutes = 12) =>
  ev('kitchen_ready', minutes, { station_id: KITCHEN, line_ids: [line(n)] });

function orderOf(events: OrderEvent[], over: Partial<OrderLine> = {}): Order {
  const lines = [
    lineOf(1, 'Quesadilla de queso', 4500, { sent_at: at(5), ...over }),
    lineOf(2, 'Quesadilla de flor', 4500, { sent_at: at(5) }),
    lineOf(3, 'Quesadilla de champinon', 4500, { sent_at: at(5) }),
  ];
  return { ...openOrderOf(1, { lines }), events };
}

const now = T0_MS + 20 * MINUTE;
const options = { stations: STATIONS, kitchen: STAFF };
const readyOf = (order: Order) => [...readyLineIdsOf([order], now, options)];

describe('the sent lines the kitchen marked done (#1916)', () => {
  it('names only the dish the cook tapped, not the two still being made', () => {
    expect(readyOf(orderOf([sent, done(3)]))).toEqual([line(3)]);
  });

  it('names none while nothing is done', () => {
    expect(readyOf(orderOf([sent]))).toEqual([]);
  });

  it('names every dish once all are done', () => {
    expect(readyOf(orderOf([sent, done(1), done(2), done(3)])).sort()).toEqual(
      [line(1), line(2), line(3)].sort(),
    );
  });

  it('a dish taken back with Volver is no longer named', () => {
    const back = ev('kitchen_recalled', 16, {
      station_id: KITCHEN,
      event_ids: [done(3).id],
      line_ids: [line(3)],
    });
    const first = done(3);
    const recall = { ...back, data: { ...back.data, event_ids: [first.id] } } as OrderEvent;
    expect(readyOf(orderOf([sent, first, recall]))).toEqual([]);
  });

  it('a dish already served is not named: it left the kitchen and the table has it', () => {
    const served = ev('served', 15, { line_ids: [line(3)] });
    expect(readyOf(orderOf([sent, done(3), served]))).toEqual([]);
  });

  it('a dish a bar did not mark done is not named by a Cocina "Listo" of another dish', () => {
    expect(readyOf(orderOf([sent, done(2)]))).toEqual([line(2)]);
  });
});
