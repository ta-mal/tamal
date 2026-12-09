import { centavos, type Order } from '@tamal/api-client';
import {
  addLine,
  addPayment,
  openOrder,
  recordPrint,
  removeLine,
  sendLines,
  voidLine,
} from '@tamal/pos-documents';
import {
  DEVICES,
  id,
  ITEMS,
  LOCATION,
  SHIFT,
  STAFF,
  T0,
  TABLES,
} from '@tamal/pos-documents/testing';
import { describe, expect, it } from 'vitest';
import type { Floor } from '../../../local/index';
import { es } from '../../../strings';
import {
  billRequested,
  minutesOpen,
  orderTitle,
  type Stage,
  stageOf,
  unsentLines,
} from '../orders';
import {
  byAttention,
  filterAreas,
  filterOrders,
  oldestOf,
  openOrdersOf,
  summarize,
  tableStage,
  totalOf,
} from './floor';

const MINUTE = 60_000;
const [ANA, BETO] = STAFF;
const actor = (by: string, minutes: number) => ({
  by,
  deviceId: DEVICES[0],
  now: T0 + minutes * MINUTE,
});

/** Without modifier groups, so a line needs no choice: Agua de jamaica, $30.00. */
const WATER = ITEMS[2];
const BEER = ITEMS[4];
if (WATER === undefined || BEER === undefined) throw new Error('the test menu has five dishes');

function opened(
  folio: string,
  table: { id: string; label: string } | null,
  by: string = ANA,
  minutes = 0,
  channel: Order['channel'] = 'dine_in',
): Order {
  return openOrder({ location: LOCATION, folio, channel, table, guests: 2 }, actor(by, minutes));
}

const withLine = (order: Order, minutes: number, item = WATER) =>
  addLine(order, { item }, actor(order.assigned_to, minutes));

function floorOf(orders: readonly Order[]): Floor {
  const at = (tableId: string) => orders.filter((order) => order.table_id === tableId);
  const [one, two, terrace] = TABLES;
  const table = (each: { id: string; label: string }, areaId: string) => ({
    table: { id: each.id, area_id: areaId, label: each.label, version: 1 },
    orders: at(each.id),
  });
  return {
    areas: [
      {
        area: { id: id(11, 1), location_id: LOCATION.id, name: 'Salón', version: 1 },
        tables: [table(one, id(11, 1)), table(two, id(11, 1))],
      },
      {
        area: { id: id(11, 2), location_id: LOCATION.id, name: 'Terraza', version: 1 },
        tables: [table(terrace, id(11, 2))],
      },
    ],
    elsewhere: orders.filter((order) => order.table_id == null),
  };
}

describe('what an order says about itself', () => {
  it('is open until its bill is asked for, and open again when a dish is added after it', () => {
    let order = withLine(opened('A-0001', TABLES[0]), 1);
    expect(stageOf(order)).toBe<Stage>('open');
    expect(billRequested(order)).toBe(false);

    order = sendLines(order, undefined, actor(ANA, 2));
    order = recordPrint(order, 'precheck_printed', actor(ANA, 30));
    expect(billRequested(order)).toBe(true);
    expect(stageOf(order)).toBe<Stage>('bill');

    // One more beer after the bill was printed: that bill is not the bill any more.
    order = withLine(order, 31, BEER);
    expect(billRequested(order)).toBe(false);
    expect(stageOf(order)).toBe<Stage>('open');
  });

  it('is open again when something is taken off after the bill was printed', () => {
    let order = withLine(withLine(opened('A-0001', TABLES[0]), 1), 2, BEER);
    order = sendLines(order, [order.lines?.[0]?.id ?? ''], actor(ANA, 3));
    order = recordPrint(order, 'precheck_printed', actor(ANA, 30));
    expect(stageOf(order)).toBe<Stage>('bill');
    // The beer that was never sent comes off: the printed bill has a beer too many.
    const beer = order.lines?.[1]?.id ?? '';
    expect(stageOf(removeLine(order, beer, actor(ANA, 31)))).toBe<Stage>('open');
    // And so does a taco the kitchen made, cancelled after the bill.
    const sent = order.lines?.[0]?.id ?? '';
    expect(
      stageOf(voidLine(order, sent, { reasonCode: 'quality', wasPrepared: true }, actor(ANA, 32))),
    ).toBe<Stage>('open');
  });

  it('is being paid once any payment is on it', () => {
    let order = withLine(withLine(opened('A-0001', TABLES[0]), 1), 1, BEER);
    order = recordPrint(order, 'precheck_printed', actor(ANA, 30));
    order = addPayment(
      order,
      { shiftId: SHIFT, method: 'card', amount: centavos(3000) },
      actor(BETO, 31),
    );
    expect(order.totals.due).toBeGreaterThan(0);
    expect(stageOf(order)).toBe<Stage>('paying');
  });

  it('counts as not sent only the lines the kitchen has not received', () => {
    let order = withLine(opened('A-0001', TABLES[0]), 1);
    expect(unsentLines(order)).toHaveLength(1);
    order = sendLines(order, undefined, actor(ANA, 2));
    expect(unsentLines(order)).toHaveLength(0);
    order = withLine(order, 3, BEER);
    expect(unsentLines(order).map((line) => line.name)).toEqual(['Cerveza']);
  });

  it('is named by its table, or by how it is served', () => {
    expect(orderTitle(opened('A-0001', TABLES[0]))).toBe('Mesa Mesa 1');
    expect(orderTitle({ channel: 'dine_in', table_label: '4' })).toBe('Mesa 4');
    expect(orderTitle({ channel: 'takeout', table_label: null })).toBe(es.pos.orderTitle.takeout);
    expect(orderTitle({ channel: 'counter', table_label: null })).toBe(es.pos.orderTitle.counter);
    expect(orderTitle({ channel: 'delivery' })).toBe(es.pos.orderTitle.delivery);
    expect(orderTitle({ channel: 'dine_in' })).toBe(es.pos.orderTitle.noTable);
  });

  it('measures its time in whole minutes, and never below zero', () => {
    const order = opened('A-0001', TABLES[0]);
    expect(minutesOpen(order, T0 + 59_999)).toBe(0);
    expect(minutesOpen(order, T0 + 25 * MINUTE)).toBe(25);
    // The device's clock is behind the one that opened the order.
    expect(minutesOpen(order, T0 - 5 * MINUTE)).toBe(0);
    expect(es.pos.elapsed(25)).toBe('25 min');
    expect(es.pos.elapsed(125)).toBe('2 h 05');
    expect(es.pos.elapsedSpoken(61)).toBe('1 hora 1 minuto');
  });
});

describe('a table', () => {
  it('is free with no order, and otherwise shows the furthest stage of its orders', () => {
    const open = withLine(opened('A-0001', TABLES[0]), 1);
    const bill = recordPrint(open, 'precheck_printed', actor(ANA, 5));
    const paying = addPayment(
      withLine(open, 2, BEER),
      { shiftId: SHIFT, method: 'cash', amount: centavos(1000) },
      actor(BETO, 6),
    );
    expect(tableStage([])).toBe('free');
    expect(tableStage([open])).toBe('open');
    expect(tableStage([open, bill])).toBe('bill');
    expect(tableStage([bill, paying, open])).toBe('paying');
  });

  it('adds up its orders with the money rules, and keeps the clock of the oldest', () => {
    const first = withLine(opened('A-0001', TABLES[0], ANA, 0), 1);
    const second = withLine(opened('A-0002', TABLES[0], BETO, 10), 11, BEER);
    expect(totalOf([first])).toBe(first.totals.total);
    expect(totalOf([first, second])).toBe(3000 + 4500);
    expect(oldestOf([second, first])).toBe(first);
    expect(oldestOf([])).toBeUndefined();
  });
});

describe('the floor', () => {
  const mine = withLine(opened('A-0001', TABLES[0], ANA, 0), 1);
  const theirs = recordPrint(
    withLine(opened('A-0002', TABLES[2], BETO, 5), 6, BEER),
    'precheck_printed',
    actor(BETO, 20),
  );
  const takeout = opened('A-0003', null, ANA, 8, 'takeout');
  const floor = floorOf([mine, theirs, takeout]);

  it('says how many tables are taken, what is owed and how many asked for the bill', () => {
    expect(summarize(floor)).toEqual({
      tables: 3,
      occupied: 2,
      orders: 3,
      due: 3000 + 4500,
      bills: 1,
    });
    expect(summarize(floorOf([]))).toEqual({ tables: 3, occupied: 0, orders: 0, due: 0, bills: 0 });
  });

  it('lists every open order, the ones waiting to pay first, then the oldest', () => {
    expect(openOrdersOf(floor)).toHaveLength(3);
    expect(byAttention(openOrdersOf(floor)).map((order) => order.folio)).toEqual([
      'A-0002',
      'A-0001',
      'A-0003',
    ]);
  });

  it('filters by area, keeping the free tables', () => {
    const terrace = filterAreas(floor, { areaId: id(11, 2), assignedTo: null });
    expect(terrace.map(({ area }) => area.name)).toEqual(['Terraza']);
    const all = filterAreas(floor, { areaId: null, assignedTo: null });
    expect(all.flatMap(({ tables }) => tables)).toHaveLength(3);
    // Nothing was copied: what did not change keeps its identity, and the screen redraws nothing.
    expect(all[0]).toBe(floor.areas[0]);
  });

  it('filters by person: only the tables with an order of theirs, and only those orders', () => {
    const anas = filterAreas(floor, { areaId: null, assignedTo: ANA });
    expect(anas.flatMap(({ tables }) => tables.map(({ table }) => table.label))).toEqual([
      'Mesa 1',
    ]);
    expect(
      filterOrders(floor.elsewhere, { areaId: null, assignedTo: ANA }).map((o) => o.folio),
    ).toEqual(['A-0003']);
    expect(filterOrders(floor.elsewhere, { areaId: null, assignedTo: BETO })).toEqual([]);
  });
});
