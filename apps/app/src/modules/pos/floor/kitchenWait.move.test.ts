import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf } from './kitchenWait';

/**
 * #1811: a dish the cook moved from Cocina to Barra with "Pasar a…" no longer holds the table's
 * tile at "En cocina" (a bar never does, #1543), nor does its Rehacer at Barra; a dish moved back
 * with "Deshacer" is Cocina's again and counts once, with #1605's REHACER. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(720);
const BAR = id(721);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(330);
const WAITER = id(331);
const STAFF = new Map([
  [COOK, true],
  [WAITER, false],
]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8700 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1), line(2)] });
const toBar = ev('kitchen_moved', 6, {
  line_id: line(1),
  from_station_id: KITCHEN,
  to_station_id: BAR,
});
const backHome = ev('kitchen_moved', 7, {
  line_id: line(1),
  from_station_id: BAR,
  to_station_id: KITCHEN,
});
const tacoReady = ev('kitchen_ready', 8, { station_id: KITCHEN, line_ids: [line(2)] });
const bothReady = ev('kitchen_ready', 8, { station_id: KITCHEN, line_ids: [line(1), line(2)] });

function orderOf(events: OrderEvent[]): Order {
  const dishes = [
    lineOf(1, 'Cerveza', 4500, { sent_at: at(5) }),
    lineOf(2, 'Taco', 3000, { sent_at: at(5) }),
  ];
  return { ...openOrderOf(1, { lines: dishes }), events };
}

const now = T0_MS + 20 * MINUTE;
const tile = (order: Order) => kitchenWaitOf([order], now, { stations: STATIONS, kitchen: STAFF });

describe('a dish moved to Barra with "Pasar a…" (#1811) and the table\'s tile', () => {
  it("no longer holds the tile once moved: the Taco's Listo is all the kitchen owes", () => {
    expect(tile(orderOf([sent, tacoReady]))?.state).toBe('waiting');
    expect(tile(orderOf([sent, toBar, tacoReady]))).toEqual({ state: 'ready' });
  });

  it('nor does its Rehacer at Barra', () => {
    const remake = ev('line_remade', 12, { line_id: line(1), station_id: BAR }, WAITER);
    expect(tile(orderOf([sent, toBar, tacoReady, remake]))).toEqual({ state: 'ready' });
  });

  it("moved back with Deshacer it is Cocina's again, and its REHACER counts it once", () => {
    expect(tile(orderOf([sent, toBar, backHome, tacoReady]))?.state).toBe('waiting');
    expect(tile(orderOf([sent, toBar, backHome, bothReady]))).toEqual({ state: 'ready' });
    const remake = ev('line_remade', 12, { line_id: line(1), station_id: KITCHEN }, WAITER);
    expect(tile(orderOf([sent, toBar, backHome, bothReady, remake]))).toEqual({
      state: 'waiting',
      minutes: 8,
      slow: false,
      done: { ready: 1, total: 2 },
    });
  });
});
