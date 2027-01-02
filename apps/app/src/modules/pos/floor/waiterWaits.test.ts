import type { Area, Order, OrderEvent, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { S } from '../../../strings';
import { ANA_ID, BETO_ID, lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { KITCHEN_SLOW_MIN } from './kitchenWait';
import { tablesOfWaiter, tableWaitOf, unsentWaitOf, waiterChips } from './waiterWaits';

/**
 * #1813 ("espera-por-mesero", approved by ERMO 2026-12-27): the strip's numbers and the dish
 * nobody sent, always against a fixed clock (`T0_MS` plus whole minutes).
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const NOW = (minutes: number) => T0_MS + minutes * MINUTE;
const STATION = id(700);

const area: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const table = (n: number, label: string): Table => ({
  id: id(n),
  area_id: area.id,
  label,
  version: 1,
});
const T1 = table(410, '1');
const T2 = table(411, '2');
const T3 = table(412, '3');
const T4 = table(413, '4');

/** A table's order by `by`, whose one dish was sent at `sentMinute` (null: never sent). */
function orderOf(n: number, t: Table, by: string, sentMinute: number | null, createdMinute = 0) {
  const line = lineOf(n, `Plato ${n}`, 5000, {
    created_at: at(createdMinute),
    ...(sentMinute === null ? {} : { sent_at: at(sentMinute) }),
  });
  const events =
    sentMinute === null
      ? []
      : [
          {
            id: id(800 + n),
            kind: 'sent',
            at: at(sentMinute),
            data: { station_id: STATION, line_ids: [line.id] },
          } as unknown as OrderEvent,
        ];
  return { ...openOrderOf(n, { table: t, by, lines: [line] }), events } as Order;
}

const floorOf = (orders: Order[]): Floor => ({
  areas: [
    {
      area,
      tables: [T1, T2, T3, T4].map((t) => ({
        table: t,
        orders: orders.filter((order) => order.table_id === t.id),
      })),
    },
  ],
  elsewhere: [],
  names: { [ANA_ID]: 'Ana', [BETO_ID]: 'Beto' },
  waiters: [],
});

describe('the dish nobody sent (#1813)', () => {
  it('counts from when the oldest unsent dish was added, amber at the kitchen mark', () => {
    const order = orderOf(1, T1, ANA_ID, null, 2);
    expect(unsentWaitOf([order], NOW(30))).toEqual({ minutes: 28, slow: true });
    expect(unsentWaitOf([order], NOW(2 + KITCHEN_SLOW_MIN - 1))?.slow).toBe(false);
    expect(unsentWaitOf([order], NOW(2 + KITCHEN_SLOW_MIN))?.slow).toBe(true);
  });

  it('is null when every dish went, and a dish held on purpose does not count', () => {
    expect(unsentWaitOf([orderOf(1, T1, ANA_ID, 3)], NOW(30))).toBeNull();
    const held = orderOf(2, T1, ANA_ID, null);
    const onHold = { ...held, lines: (held.lines ?? []).map((l) => ({ ...l, held: true })) };
    expect(unsentWaitOf([onHold as Order], NOW(30))).toBeNull();
  });
});

describe('the waiter chips (#1813)', () => {
  // Ana: T1 sent at 8 (22 min at 30), T2 sent at 21 (9 min). Beto: T3 sent at 16 (14 min).
  // T4 is Ana's with a dish never sent, added at 2 (28 min).
  const orders = [
    orderOf(1, T1, ANA_ID, 8),
    orderOf(2, T2, ANA_ID, 21),
    orderOf(3, T3, BETO_ID, 16),
    orderOf(4, T4, ANA_ID, null, 2),
  ];

  it('counts tables and the longest wait per waiter, the longest first', () => {
    const chips = waiterChips(floorOf(orders), NOW(30));
    expect(chips.map((c) => [c.name, c.tables, c.longest, c.slow])).toEqual([
      ['Ana', 3, 28, true],
      ['Beto', 1, 14, true],
    ]);
  });

  it('is amber exactly at the kitchen mark and not a minute before', () => {
    const justUnder = [orderOf(1, T1, BETO_ID, 30 - (KITCHEN_SLOW_MIN - 1))];
    const justAt = [orderOf(1, T1, BETO_ID, 30 - KITCHEN_SLOW_MIN)];
    expect(waiterChips(floorOf(justUnder), NOW(30))[0]).toMatchObject({ longest: 9, slow: false });
    expect(waiterChips(floorOf(justAt), NOW(30))[0]).toMatchObject({ longest: 10, slow: true });
  });

  it('a waiter whose tables wait for nothing has a chip with no minutes, last', () => {
    const served = { ...orderOf(3, T3, BETO_ID, 16), lines: [] } as Order;
    const chips = waiterChips(floorOf([...orders.slice(0, 1), served]), NOW(30));
    expect(chips.map((c) => [c.name, c.longest])).toEqual([
      ['Ana', 22],
      ['Beto', null],
    ]);
    expect(S.pos.floor.waiterChip('Beto', 1, null)).toBe('Beto · 1 mesa');
  });

  it('says the chip in the manager words', () => {
    expect(S.pos.floor.waiterChip('Ana', 3, 18)).toBe('Ana · 3 mesas · 18 min máx');
  });

  // TM-1948 ("todos-en-tira", proposed, recommended default, waiter loop r81): a waiter who
  // signed in today and holds no table is on the strip too, "Pepe · 0", faded, at the end.
  const PEPE_ID = id(55);
  const working = [
    { id: ANA_ID, name: 'Ana' },
    { id: BETO_ID, name: 'Beto' },
    { id: PEPE_ID, name: 'Pepe Ramírez' },
  ];

  it('adds a signed-in waiter with no table at the end, by first name, marked idle', () => {
    const chips = waiterChips(floorOf(orders), NOW(30), {}, working);
    expect(chips.map((c) => [c.name, c.tables, c.longest, c.slow, c.idle])).toEqual([
      ['Ana', 3, 28, true, false],
      ['Beto', 1, 14, true, false],
      ['Pepe', 0, null, false, true],
    ]);
    expect(S.pos.floor.waiterChip('Pepe', 0, null)).toBe('Pepe · 0');
    expect(S.pos.floor.waiterChipSpoken('Pepe', 0, null)).toBe('Pepe: sin mesas abiertas');
  });

  it('puts idle waiters after waiters whose tables wait for nothing, by name', () => {
    const served = { ...orderOf(3, T3, BETO_ID, 16), lines: [] } as Order;
    const more = [...working, { id: id(56), name: 'Alma' }];
    const chips = waiterChips(floorOf([served]), NOW(30), {}, more);
    expect(chips.map((c) => [c.name, c.idle])).toEqual([
      ['Beto', false],
      ['Alma', true],
      ['Ana', true],
      ['Pepe', true],
    ]);
  });

  it('adds nobody when no one is told to work today, and a waiter with tables once', () => {
    expect(waiterChips(floorOf(orders), NOW(30), {}, []).map((c) => c.name)).toEqual([
      'Ana',
      'Beto',
    ]);
    expect(waiterChips(floorOf(orders), NOW(30), {}, working.slice(0, 2))).toHaveLength(2);
  });

  it("shows one waiter's tables, the longest wait first", () => {
    const tables = floorOf(orders).areas.flatMap((a) => a.tables);
    expect(tablesOfWaiter(tables, ANA_ID, NOW(30)).map((t) => t.table.label)).toEqual([
      '4',
      '1',
      '2',
    ]);
    expect(tableWaitOf([], NOW(30))).toBeNull();
  });

  // TM-2303: a bill shown at minute 5, then a dish at minute 10 (even at the same total, as a
  // swap for one of the same price): the table is still "Cuenta pedida" but the dish waits.
  it('counts a dish added after a shown bill that kept the same total', () => {
    const base = orderOf(1, T1, ANA_ID, null, 0);
    const billed = {
      ...base,
      events: [
        { id: id(900), kind: 'precheck_printed', at: at(5), data: { total: base.totals.total } },
      ],
    } as unknown as Order;
    expect(tableWaitOf([billed], NOW(8))).toBeNull();
    const more = lineOf(2, 'Plato 2', 5000, { created_at: at(10) });
    const after: Order = { ...billed, lines: [...(billed.lines ?? []), more] };
    // The same total as the bill: the new dish replaced one of the same price.
    const moved: Order = { ...after, totals: { ...after.totals, total: billed.totals.total } };
    expect(tableWaitOf([moved], NOW(15))).not.toBeNull();
  });
});
