import type { Area, Order, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';
import {
  billRequested,
  minutesOpen,
  orderTitle,
  stageOf,
  unsentLines,
  type Stage,
} from '../orders';
import { ANA_ID, BETO_ID, lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import {
  byAttention,
  filterAreas,
  oldestOf,
  openOrdersOf,
  summarize,
  tableAmountText,
  tableStage,
  totalOf,
} from './floor';

const area = (n: number, name: string): Area => ({
  id: id(n),
  location_id: LOCATION_ID,
  name,
  version: 1,
});
const table = (n: number, areaId: string, label: string): Table => ({
  id: id(n),
  area_id: areaId,
  label,
  version: 1,
});
const UNO = table(410, id(11), '1');
const DOS = table(411, id(11), '2');
const TERRAZA_1 = table(412, id(12), 'T1');

const WATER = lineOf(1, 'Agua de jamaica', 3000);
const BEER = lineOf(2, 'Cerveza', 4500);

function floorOf(orders: ReturnType<typeof openOrderOf>[]): Floor {
  const at = (tableId: string) => orders.filter((order) => order.table_id === tableId);
  return {
    areas: [
      {
        area: area(11, 'Salón'),
        tables: [UNO, DOS].map((t) => ({ table: t, orders: at(t.id) })),
      },
      { area: area(12, 'Terraza'), tables: [{ table: TERRAZA_1, orders: at(TERRAZA_1.id) }] },
    ],
    elsewhere: orders.filter((order) => order.table_id == null),
    names: { [ANA_ID]: 'Ana', [BETO_ID]: 'Beto' },
    waiters: [],
  };
}

describe('what an order says about itself', () => {
  it('is open until its bill is asked for, and open again when a dish is added after it', () => {
    const open = openOrderOf(1, { table: UNO, lines: [WATER] });
    expect(stageOf(open)).toBe<Stage>('open');
    const bill = openOrderOf(1, { table: UNO, lines: [WATER], billAtMinute: 30 });
    expect(billRequested(bill)).toBe(true);
    expect(stageOf(bill)).toBe<Stage>('bill');
    // One more beer after the bill was printed: that bill is not the bill any more.
    const later = openOrderOf(1, {
      table: UNO,
      lines: [WATER, { ...BEER, created_at: new Date(T0_MS + 31 * MINUTE).toISOString() }],
      billAtMinute: 30,
    });
    expect(billRequested(later)).toBe(false);
    expect(stageOf(later)).toBe<Stage>('open');
  });

  it('is being paid once any payment is on it', () => {
    const paying = openOrderOf(1, {
      table: UNO,
      lines: [WATER, BEER],
      paid: 3000,
      billAtMinute: 30,
    });
    expect(stageOf(paying)).toBe<Stage>('paying');
  });

  it('counts as not sent only the live lines the kitchen has not received', () => {
    const order = openOrderOf(1, {
      table: UNO,
      lines: [
        { ...WATER, sent_at: '2026-12-13T18:02:00Z' },
        BEER,
        { ...lineOf(3, 'Tostadas', 5000), void: { at: 'x', by: 'y', reason_code: 'z' } } as never,
      ],
    });
    expect(unsentLines(order).map((line) => line.name)).toEqual(['Cerveza']);
  });

  it('is named by its table, or by how it is served', () => {
    expect(orderTitle(openOrderOf(1, { table: UNO }))).toBe('Mesa 1');
    expect(orderTitle({ channel: 'takeout', table_label: null })).toBe('Para llevar');
    expect(orderTitle({ channel: 'counter', table_label: null })).toBe('Venta rápida');
    expect(orderTitle({ channel: 'dine_in' })).toBe('Sin mesa');
  });

  it('measures its time in whole minutes, and never below zero', () => {
    const order = openOrderOf(1, { table: UNO });
    expect(minutesOpen(order, T0_MS + 59_999)).toBe(0);
    expect(minutesOpen(order, T0_MS + 25 * MINUTE)).toBe(25);
    // The device's clock is behind the one that opened the order.
    expect(minutesOpen(order, T0_MS - 5 * MINUTE)).toBe(0);
    expect(S.pos.elapsed(25)).toBe('25 min');
    expect(S.pos.elapsed(125)).toBe('2 h 05');
    expect(S.pos.elapsedSpoken(61)).toBe('1 hora 1 minuto');
  });
});

describe('a table', () => {
  it('is free with no order, and otherwise shows the furthest stage of its orders', () => {
    const open = openOrderOf(1, { table: UNO, lines: [WATER] });
    const bill = openOrderOf(2, { table: UNO, lines: [WATER], billAtMinute: 5 });
    const paying = openOrderOf(3, { table: UNO, lines: [WATER], paid: 1000 });
    expect(tableStage([])).toBe('free');
    expect(tableStage([open])).toBe('open');
    expect(tableStage([open, bill])).toBe('bill');
    expect(tableStage([bill, paying, open])).toBe('paying');
  });

  it('is "settled" only when every order on it is paid; one still owing keeps the table from reading paid (#880)', () => {
    const base = openOrderOf(4, { table: UNO, lines: [WATER], paid: 3000 });
    const settled = {
      ...base,
      payments: [{ id: id(950), method: 'qr', amount: 3000, created_at: base.opened_at }],
      checks: [{ id: id(951), seq: 1, status: 'paid', totals: base.totals }],
    } as unknown as Order;
    const owing = openOrderOf(5, { table: UNO, lines: [BEER] });
    const paying = openOrderOf(6, { table: UNO, lines: [WATER], paid: 1000 });
    expect(stageOf(settled)).toBe<Stage>('settled');
    expect(tableStage([settled])).toBe('settled');
    expect(tableStage([settled, owing])).toBe('open');
    expect(tableStage([owing, settled, paying])).toBe('paying');
  });

  it('says what is left to pay when an order of the table is partly paid (#1220)', () => {
    const plain = openOrderOf(1, { table: UNO, lines: [WATER] });
    const partly = openOrderOf(2, { table: UNO, lines: [BEER], paid: 1000 });
    const settled = openOrderOf(3, { table: UNO, lines: [WATER], paid: 3000 });
    expect(tableAmountText([plain])).toBe('$30.00');
    expect(tableAmountText([partly])).toBe('Por cobrar $35.00');
    // A paid order nobody closed yet owes nothing: only the other order's due counts.
    expect(tableAmountText([settled, partly])).toBe('Por cobrar $35.00');
    expect(tableAmountText([plain, partly])).toBe('Por cobrar $65.00');
    expect(tableAmountText([settled])).toBe('$30.00');
    // Paid in full next to an order nobody has paid on: only the second still owes.
    expect(tableAmountText([settled, plain])).toBe('Por cobrar $30.00');
  });

  it('adds up its orders with the money rules, and keeps the clock of the oldest', () => {
    const first = openOrderOf(1, { table: UNO, lines: [WATER], minutes: 0 });
    const second = openOrderOf(2, { table: UNO, lines: [BEER], minutes: 10, by: BETO_ID });
    expect(totalOf([first])).toBe(first.totals.total);
    expect(totalOf([first, second])).toBe(7500);
    expect(oldestOf([second, first])).toBe(first);
    expect(oldestOf([])).toBeUndefined();
  });
});

describe('the floor', () => {
  const mine = openOrderOf(1, { table: UNO, lines: [WATER], minutes: 0 });
  const theirs = openOrderOf(2, {
    table: TERRAZA_1,
    lines: [BEER],
    minutes: 5,
    by: BETO_ID,
    billAtMinute: 20,
  });
  const takeout = openOrderOf(3, { channel: 'takeout', lines: [WATER], minutes: 8 });
  const floor = floorOf([mine, theirs, takeout]);

  it('says how many tables are taken, what is owed and how many asked for the bill', () => {
    expect(summarize(floor)).toEqual({
      tables: 3,
      occupied: 2,
      orders: 3,
      due: 3000 + 4500 + 3000,
      bills: 1,
    });
    expect(summarize(floorOf([]))).toEqual({ tables: 3, occupied: 0, orders: 0, due: 0, bills: 0 });
  });

  it('counts only one person\'s tables and what their orders owe under "Mis mesas" (#1535)', () => {
    expect(summarize(floor, ANA_ID)).toEqual({
      tables: 1,
      occupied: 1,
      orders: 2,
      due: 3000 + 3000,
      bills: 0,
    });
    expect(summarize(floor, BETO_ID)).toEqual({
      tables: 1,
      occupied: 1,
      orders: 1,
      due: 4500,
      bills: 1,
    });
    expect(summarize(floor, 'nobody')).toEqual({
      tables: 0,
      occupied: 0,
      orders: 0,
      due: 0,
      bills: 0,
    });
    expect(summarize(floor, null)).toEqual(summarize(floor));
  });

  it('does not let an order paid twice take away what the others owe (#908)', () => {
    const twice = openOrderOf(4, { table: DOS, lines: [WATER], paid: 5000 });
    expect(twice.totals.due).toBeLessThan(0);
    expect(summarize(floorOf([mine, twice])).due).toBe(3000);
  });

  it('stops the sums at the money cap instead of throwing (#993)', () => {
    const CAP = Number.MAX_SAFE_INTEGER;
    const near = (n: number, tableOf: Table) => {
      const order = openOrderOf(n, { table: tableOf, lines: [WATER] });
      return {
        ...order,
        totals: { ...order.totals, total: CAP - 10, due: CAP - 10 },
      } as unknown as Order;
    };
    const a = near(6, UNO);
    const b = near(7, UNO);
    expect(totalOf([a, b])).toBe(CAP);
    expect(totalOf([a])).toBe(CAP - 10);
    expect(summarize(floorOf([a, b])).due).toBe(CAP);
  });

  it('calls a check that is being captured "capturing", apart from one a guest is still paying (#908)', () => {
    const base = openOrderOf(5, { table: UNO, lines: [WATER], paid: 3000 });
    const check = { id: id(960), seq: 1, status: 'open', totals: base.totals };
    const started = {
      id: id(961),
      kind: 'qr_checkout_started',
      at: new Date(T0_MS).toISOString(),
      data: {
        checkout_id: id(962),
        check_id: check.id,
        amount: 3000,
        tip: 0,
        hold_until: new Date(T0_MS + 10 * MINUTE).toISOString(),
      },
    };
    const paying = {
      ...base,
      checks: [{ ...check, totals: { ...base.totals, paid: 0, due: 3000 } }],
      events: [started],
    } as unknown as Order;
    const capturing = {
      ...base,
      checks: [check],
      events: [started],
      payments: [
        {
          id: id(963),
          check_id: check.id,
          method: 'qr',
          amount: 3000,
          created_at: new Date(T0_MS + MINUTE).toISOString(),
        },
      ],
    } as unknown as Order;
    expect(stageOf(paying, T0_MS + 2 * MINUTE)).toBe<Stage>('qr');
    expect(stageOf(capturing, T0_MS + 2 * MINUTE)).toBe<Stage>('qrCapturing');
    expect(S.pos.stage.qr).toBe('Pagando por QR…');
    expect(S.pos.stage.qrCapturing).toBe('Cobrando por QR…');
    expect(tableStage([capturing], T0_MS + 2 * MINUTE)).toBe('qrCapturing');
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
    const terrace = filterAreas(floor, id(12));
    expect(terrace.map(({ area: a }) => a.name)).toEqual(['Terraza']);
    const all = filterAreas(floor, null);
    expect(all.flatMap(({ tables }) => tables)).toHaveLength(3);
    // Nothing was copied: the screen redraws nothing that did not change.
    expect(all[0]).toBe(floor.areas[0]);
    expect(filterAreas(floor, id(999))).toBe(floor.areas);
  });
});
