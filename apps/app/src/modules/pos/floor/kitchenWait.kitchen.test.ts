import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf, servedTargets } from './kitchenWait';

/**
 * #1573, #1575: the tile's "Lista para servir" reads a "Listo" the way Cocina does
 * (`marksReady`): not one by a person the staff list shows without `pos.kitchen`, and not one the
 * server could not prove its person for (`unproven`). A cook who left the list still counts.
 * Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const WAITER = id(311);
const LEFT = id(312);
/** The tablet's staff list: whether each person holds `pos.kitchen`. */
const STAFF = new Map([
  [COOK, true],
  [WAITER, false],
]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8100 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = (minutes: number) => ev('sent', minutes, { station_id: KITCHEN, line_ids: [line(1)] });
const ready = (minutes: number, by: string, unproven?: boolean): OrderEvent => ({
  ...ev('kitchen_ready', minutes, { station_id: KITCHEN, line_ids: [line(1)] }, by),
  ...(unproven === undefined ? {} : { unproven }),
});

function orderOf(events: OrderEvent[]): Order {
  const lines = [lineOf(1, 'Plato 1', 5000, { sent_at: at(5) })];
  return { ...openOrderOf(1, { lines }), events };
}

const now = T0_MS + 20 * MINUTE;
const tile = (order: Order) =>
  kitchenWaitOf([order], now, { stations: STATIONS, kitchen: STAFF })?.state;
const serves = (order: Order) =>
  servedTargets([order], now, STATIONS, STAFF).flatMap((t) => t.lineIds);

describe('whose "Listo" the tile trusts', () => {
  it('a listed cook, or one who left the list in the shift', () => {
    expect(tile(orderOf([sent(5), ready(12, COOK)]))).toBe('ready');
    expect(tile(orderOf([sent(5), ready(12, LEFT)]))).toBe('ready');
    expect(serves(orderOf([sent(5), ready(12, LEFT)]))).toEqual([line(1)]);
  });

  it('not a person the staff list shows without pos.kitchen (#1573)', () => {
    const order = orderOf([sent(5), ready(12, WAITER)]);
    expect(tile(order)).toBe('waiting');
    expect(serves(order)).toEqual([]);
  });

  it('not one the server could not prove, in any order of arrival (#1575)', () => {
    const forged = ready(12, COOK, true);
    const order = orderOf([sent(5), forged]);
    expect(tile(order)).toBe('waiting');
    expect(serves(order)).toEqual([]);
    // The cook's own "Listo" later stands, whichever event the tablet got first.
    const honest = ready(15, COOK, false);
    expect(tile(orderOf([sent(5), forged, honest]))).toBe('ready');
    expect(tile(orderOf([honest, forged, sent(5)]))).toBe('ready');
  });
});
