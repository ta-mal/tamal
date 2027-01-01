import type { Area, Order, OrderEvent, OrderLine, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { ANA_ID, BETO_ID, lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import {
  EMPTY_MEMORY,
  noticeLine,
  openedTable,
  readingStep,
  readyTablesOf,
  stepNotice,
  type NoticeMemory,
} from './readyNotice';

/**
 * TM-2108 (proposed, recommended default, waiter loop r117): who is told that a dish is ready, the
 * stacking, what clears the line and the one chime per arrival. Fixed clocks only: `T0_MS` plus
 * whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const NOW = T0_MS + 20 * MINUTE;
const KITCHEN = id(700);
const BAR = id(701);
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);

const area: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const table = (n: number, label: string): Table => ({
  id: id(n),
  area_id: area.id,
  label,
  version: 1,
});
const T3 = table(410, '3');
const T4 = table(411, '4');
const T7 = table(412, '7');

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>) =>
  ({
    id: id(8800 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data,
  }) as unknown as OrderEvent;

/** A table's order by `by` with `dishes` dishes sent at minute 5 to `station`. */
function orderOf(
  n: number,
  t: Table,
  by: string,
  dishes: number,
  station = KITCHEN,
  extra: OrderEvent[] = [],
) {
  const lines: OrderLine[] = [];
  for (let i = 0; i < dishes; i += 1) {
    lines.push(lineOf(n * 10 + i, `Plato ${n}.${i}`, 5000, { sent_at: at(5) }));
  }
  const sent = ev('sent', 5, { station_id: station, line_ids: lines.map((l) => l.id) });
  return {
    ...openOrderOf(n, { table: t, by, lines }),
    events: [sent, ...extra],
  } as Order;
}
const listo = (order: Order, dish: number, station = KITCHEN) =>
  ev('kitchen_ready', 12, { station_id: station, line_ids: [order.lines?.[dish]?.id] });
const served = (order: Order, dish: number) =>
  ev('served', 15, { line_ids: [order.lines?.[dish]?.id] });

const floorOf = (orders: Order[]): Floor => ({
  areas: [
    {
      area,
      tables: [T3, T4, T7].map((t) => ({
        table: t,
        orders: orders.filter((order) => order.table_id === t.id),
      })),
    },
  ],
  elsewhere: [],
  names: { [ANA_ID]: 'Ana', [BETO_ID]: 'Beto' },
  waiters: [],
});
const options = { kitchen: STAFF };
const readyOf = (orders: Order[], who = ANA_ID) =>
  readyTablesOf(floorOf(orders), who, NOW, options);

/** An order with its dish 0 already marked Listo by the cook. */
function withListo(n: number, t: Table, by: string, dishes = 1, station = KITCHEN) {
  const base = orderOf(n, t, by, dishes, station);
  return { ...base, events: [...(base.events ?? []), listo(base, 0, station)] } as Order;
}

describe('who is told (own tables only)', () => {
  it("names the waiter's own table whose dish the cook marked Listo", () => {
    const own = withListo(4, T4, ANA_ID);
    expect(readyOf([own]).map((t) => [t.label, t.orderId])).toEqual([['4', own.id]]);
  });

  it("never tells her about another waiter's table", () => {
    const theirs = withListo(4, T4, BETO_ID);
    expect(readyOf([theirs], ANA_ID)).toEqual([]);
    expect(readyOf([theirs], BETO_ID)).toHaveLength(1);
  });

  it('says nothing for a dish still cooking, and counts one dish of several as ready', () => {
    expect(readyOf([orderOf(4, T4, ANA_ID, 2)])).toEqual([]);
    expect(readyOf([withListo(4, T4, ANA_ID, 2)])).toHaveLength(1);
  });

  it("counts the bar's Listo too, not only the kitchen's", () => {
    expect(readyOf([withListo(4, T4, ANA_ID, 1, BAR)])).toHaveLength(1);
  });

  it('clears once the dish is served', () => {
    const own = withListo(4, T4, ANA_ID);
    const done = { ...own, events: [...(own.events ?? []), served(own, 0)] } as Order;
    expect(readyOf([done])).toEqual([]);
  });
});

describe('the line: stacking, clearing and the chime', () => {
  const four = withListo(4, T4, ANA_ID);
  const seven = withListo(7, T7, ANA_ID);

  it('one ready table reads "Mesa 4 lista", several stack into one line', () => {
    expect(noticeLine(readyOf([four]))).toBe('Mesa 4 lista');
    expect(noticeLine(readyOf([four, seven]))).toBe('2 mesas listas');
    expect(noticeLine([])).toBeNull();
  });

  it('the first reading shows what is ready without a chime; a later arrival chimes once', () => {
    const first = stepNotice(EMPTY_MEMORY, readyOf([four]));
    expect(first.shown.map((t) => t.label)).toEqual(['4']);
    expect(first.fresh).toEqual([]);
    const second = stepNotice(first.memory, readyOf([four, seven]));
    expect(second.shown).toHaveLength(2);
    expect(second.fresh.map((t) => t.label)).toEqual(['7']);
    const again = stepNotice(second.memory, readyOf([four, seven]));
    expect(again.fresh).toEqual([]);
  });

  it('a second dish of the same table marked Listo chimes again', () => {
    const base = orderOf(4, T4, ANA_ID, 2);
    const one = { ...base, events: [...(base.events ?? []), listo(base, 0)] } as Order;
    const both = { ...one, events: [...(one.events ?? []), listo(base, 1)] } as Order;
    const first = stepNotice(EMPTY_MEMORY, readyOf([one]));
    expect(stepNotice(first.memory, readyOf([both])).fresh.map((t) => t.label)).toEqual(['4']);
  });

  it('opening the table clears its part of the line, and only that table', () => {
    const first = stepNotice(EMPTY_MEMORY, readyOf([four, seven]));
    const [opened] = first.shown;
    if (opened === undefined) throw new Error('nothing shown');
    const memory: NoticeMemory = openedTable(first.memory, opened);
    const next = stepNotice(memory, readyOf([four, seven]));
    expect(next.shown.map((t) => t.label)).toEqual(['7']);
    expect(next.fresh).toEqual([]);
  });

  it('a table she opened shows again when another dish of it is marked Listo later', () => {
    const base = orderOf(4, T4, ANA_ID, 2);
    const one = { ...base, events: [...(base.events ?? []), listo(base, 0)] } as Order;
    const both = { ...one, events: [...(one.events ?? []), listo(base, 1)] } as Order;
    const first = stepNotice(EMPTY_MEMORY, readyOf([one]));
    const [opened] = first.shown;
    if (opened === undefined) throw new Error('nothing shown');
    const seen = stepNotice(openedTable(first.memory, opened), readyOf([one]));
    expect(seen.shown).toEqual([]);
    const later = stepNotice(seen.memory, readyOf([both]));
    expect(later.shown.map((t) => t.label)).toEqual(['4']);
    expect(later.fresh.map((t) => t.label)).toEqual(['4']);
  });

  it('a floor not read yet changes nothing: what is ready at sign-in never chimes', () => {
    const before = readingStep(EMPTY_MEMORY, null, null);
    expect(before.shown).toEqual([]);
    expect(before.memory.announced).toBeNull();
    const loaded = readingStep(before.memory, readyOf([four]), null);
    expect(loaded.shown.map((t) => t.label)).toEqual(['4']);
    expect(loaded.fresh).toEqual([]);
    // ...and a dish that arrives after it does.
    expect(readingStep(loaded.memory, readyOf([four, seven]), null).fresh).toHaveLength(1);
  });

  it('the table she is inside is not named: she is looking at it', () => {
    const base = readingStep(EMPTY_MEMORY, readyOf([four]), null);
    const inside = readingStep(base.memory, readyOf([four, seven]), T7.id);
    expect(inside.shown.map((t) => t.label)).toEqual(['4']);
    expect(inside.fresh).toEqual([]);
  });

  it('on a table with two bills, "Ver mesa" opens the bill that holds the ready dish', () => {
    const cooking = orderOf(5, T3, ANA_ID, 1);
    const ready = withListo(6, T3, ANA_ID);
    const [found] = readyOf([cooking, ready]);
    expect(found?.orderId).toBe(ready.id);
  });

  it('serving the dish removes the table from the line', () => {
    const first = stepNotice(EMPTY_MEMORY, readyOf([four, seven]));
    const done = { ...four, events: [...(four.events ?? []), served(four, 0)] } as Order;
    const next = stepNotice(first.memory, readyOf([done, seven]));
    expect(next.shown.map((t) => t.label)).toEqual(['7']);
  });
});
