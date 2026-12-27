import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { replacementsAt } from '../../../local/kitchenDocs';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf, servedTargets } from './kitchenWait';

/**
 * #1673 (proposed, recommended default, waiter loop r22): a dish a "Rehacer" replaced while its
 * ticket was open is never named in a "Listo" `line_ids` (Cocina no longer offers it). The table's
 * tile reads it ready once the REHACER that replaced it (the last of its chain) has its "Listo",
 * so "Lista para servir" comes back as Cocina shows the dish done. Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(310);
const WAITER = id(311);
const STAFF = new Map([
  [COOK, true],
  [WAITER, false],
]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>, by = COOK) =>
  ({ id: id(8400 + (serial += 1)), kind, at: at(minutes), by, data }) as unknown as OrderEvent;
const sent = ev('sent', 5, { station_id: KITCHEN, line_ids: [line(1), line(2)] });
const remake = ev('line_remade', 7, { line_id: line(1), station_id: KITCHEN }, WAITER);
const second = ev(
  'line_remade',
  9,
  { line_id: line(1), station_id: KITCHEN, replaces: remake.id },
  WAITER,
);
// Cocina's "Listo" on the first ticket names only what it still cooks there.
const readyRest = ev('kitchen_ready', 10, { station_id: KITCHEN, line_ids: [line(2)] });
const readyRemake = (of: OrderEvent) =>
  ev('kitchen_ready', 12, { station_id: KITCHEN, line_ids: [], remake_ids: [of.id] });

function orderOf(events: OrderEvent[]): Order {
  const lines = [
    lineOf(1, 'Gringa', 6500, { sent_at: at(5) }),
    lineOf(2, 'Taco', 3000, { sent_at: at(5) }),
  ];
  return { ...openOrderOf(1, { lines }), events };
}

const now = T0_MS + 20 * MINUTE;
const options = { stations: STATIONS, kitchen: STAFF };
const tile = (order: Order) => kitchenWaitOf([order], now, options);

describe('a replaced dish on the floor (#1673)', () => {
  it('waits while the REHACER cooks and is ready with its "Listo"', () => {
    // #1712: the Taco is done, the Gringa's REHACER still cooks: "1 de 2 listos".
    expect(tile(orderOf([sent, remake, readyRest]))).toEqual({
      state: 'waiting',
      minutes: 15,
      slow: true,
      done: { ready: 1, total: 2 },
    });
    const done = orderOf([sent, remake, readyRest, readyRemake(remake)]);
    expect(tile(done)).toEqual({ state: 'ready' });
    // #1685: the tap names the REHACER it serves, so the first ticket it replaced stays replaced.
    expect(servedTargets([done], now, STATIONS, STAFF)).toEqual([
      { orderId: done.id, lineIds: [line(1), line(2)], remakeIds: [remake.id] },
    ]);
  });

  it('serving the REHACER keeps its first ticket replaced on Cocina (#1685)', () => {
    const done = orderOf([sent, remake, readyRest, readyRemake(remake)]);
    const [target] = servedTargets([done], now, STATIONS, STAFF);
    if (target === undefined) throw new Error('the tile offers no "Lista para servir"');
    const mark = ev(
      'served',
      13,
      { line_ids: target.lineIds, remake_ids: target.remakeIds },
      WAITER,
    );
    const served: Order = { ...done, events: [...(done.events ?? []), mark] };
    const after = replacementsAt(served, STAFF, STATIONS, now);
    expect([...after.firstTickets]).toEqual([line(1)]);
    expect([...after.replacing]).toEqual([remake.id]);
    // A Rehacer after it went to the table (naming that REHACER, as the tablet does) is a REHACER
    // of its own.
    const third = ev(
      'line_remade',
      14,
      { line_id: line(1), station_id: KITCHEN, replaces: remake.id },
      WAITER,
    );
    const again = { ...served, events: [...(served.events ?? []), third] };
    expect([...replacementsAt(again, STAFF, STATIONS, now).replacing]).toEqual([remake.id]);
  });

  it('a chain names only its REHACER still standing (#1685)', () => {
    const done = orderOf([sent, remake, second, readyRest, readyRemake(second)]);
    expect(servedTargets([done], now, STATIONS, STAFF)).toEqual([
      { orderId: done.id, lineIds: [line(1), line(2)], remakeIds: [second.id] },
    ]);
  });

  it('a chain is ready only with the "Listo" of its last REHACER', () => {
    expect(tile(orderOf([sent, remake, second, readyRest, readyRemake(remake)]))?.state).toBe(
      'waiting',
    );
    expect(tile(orderOf([sent, remake, second, readyRest, readyRemake(second)]))).toEqual({
      state: 'ready',
    });
  });

  it('a remake sent to another station replaces nothing: the dish still waits for its Listo', () => {
    const elsewhere = ev('line_remade', 7, { line_id: line(1), station_id: BAR }, WAITER);
    const order = orderOf([sent, elsewhere, readyRest, readyRemake(elsewhere)]);
    expect(tile(order)?.state).toBe('waiting');
  });
});
