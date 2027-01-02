import type { Area, Order, OrderEvent, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from '../../../local/fixtures.testing';
import type { Floor } from '../../../local/queries';
import { ANA_ID, BETO_ID, lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import {
  EMPTY_RECEIVED,
  noticeTables,
  receivedCandidatesOf,
  receivedLine,
  stepReceived,
  type ReceivedMemory,
} from './receivedTable';

/**
 * TM-2337 (proposed, recommended default, blind loop r173): who is told that a table was handed
 * over to her. Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const NOW = T0_MS + 5 * MINUTE;
const area: Area = { id: id(11), location_id: LOCATION_ID, name: 'Salón', version: 1 };
const table = (n: number, label: string): Table => ({
  id: id(n),
  area_id: area.id,
  label,
  version: 1,
});
const T2 = table(420, '2');
const T5 = table(421, '5');

let serial = 0;
/** A hand-over event: `by` made it, `from` gave the table, `to` got it. */
const handOver = (by: string, from: string, to: string, minutes: number) =>
  ({
    id: id(9100 + (serial += 1)),
    kind: 'waiter_changed',
    at: at(minutes),
    by,
    device_id: id(60),
    data: { from, to },
  }) as unknown as OrderEvent;

/** An order opened by `opener`, now held by `holder`, with its events. */
function orderOf(n: number, t: Table, holder: string, events: OrderEvent[], unsent = 0): Order {
  const lines = Array.from({ length: unsent }, (_, i) => lineOf(n * 10 + i, `Plato ${i}`, 5000));
  return { ...openOrderOf(n, { table: t, by: holder, lines }), events };
}

const floorOf = (orders: Order[]): Floor => ({
  areas: [
    {
      area,
      tables: [T2, T5].map((t) => ({
        table: t,
        orders: orders.filter((order) => order.table_id === t.id),
      })),
    },
  ],
  elsewhere: [],
  names: { [ANA_ID]: 'Ana García', [BETO_ID]: 'Beto' },
  waiters: [],
});
const candidates = (orders: Order[], me = BETO_ID) => receivedCandidatesOf(floorOf(orders), me);

/** Reads `orders` in turn as Beto's tablet would, from a first reading. */
function read(memory: ReceivedMemory, orders: Order[], inside: string | null = null, now = NOW) {
  return stepReceived(memory, candidates(orders), inside, now);
}

describe('which tables came to her by a hand-over', () => {
  it('names the giver by first name, and counts the dishes that came unsent', () => {
    const order = orderOf(5, T5, BETO_ID, [handOver(ANA_ID, ANA_ID, BETO_ID, 1)], 2);
    const [only, ...rest] = candidates([order]);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ label: '5', orderId: order.id, from: 'Ana', unsent: 2 });
  });

  it('is nothing for a table she took for herself', () => {
    const order = orderOf(5, T5, BETO_ID, [handOver(BETO_ID, ANA_ID, BETO_ID, 1)]);
    expect(candidates([order])).toEqual([]);
  });

  it('is nothing once the table was handed on again, or when it was never hers', () => {
    const away = orderOf(5, T5, ANA_ID, [
      handOver(ANA_ID, ANA_ID, BETO_ID, 1),
      handOver(BETO_ID, BETO_ID, ANA_ID, 2),
    ]);
    expect(candidates([away])).toEqual([]);
    expect(candidates([orderOf(2, T2, ANA_ID, [])])).toEqual([]);
  });

  it('says the giver is unknown when the device has no name for them', () => {
    const order = orderOf(5, T5, BETO_ID, [handOver(id(399), id(399), BETO_ID, 1)]);
    expect(candidates([order])[0]?.from).toBeNull();
  });
});

describe('when she is told', () => {
  const asks = orderOf(5, T5, BETO_ID, [handOver(ANA_ID, ANA_ID, BETO_ID, 4)]);

  it('says nothing on the first reading (a table already hers), with no sound', () => {
    const first = read(EMPTY_RECEIVED, [asks]);
    expect(first.shown).toEqual([]);
    expect(first.fresh).toEqual([]);
  });

  it('says nothing while the floor is not read yet, and keeps waiting for the baseline', () => {
    const waiting = stepReceived(EMPTY_RECEIVED, null, null, NOW);
    expect(waiting.memory).toBe(EMPTY_RECEIVED);
    expect(read(waiting.memory, [asks]).fresh).toEqual([]);
  });

  it('tells her once when a table is handed to her after the first reading', () => {
    const baseline = read(EMPTY_RECEIVED, []);
    const arrived = read(baseline.memory, [asks]);
    expect(arrived.fresh.map((t) => t.label)).toEqual(['5']);
    expect(arrived.shown.map((t) => t.label)).toEqual(['5']);
    // The same floor read again: still shown (it stays until tapped), but no new chime.
    const again = read(arrived.memory, [asks]);
    expect(again.shown).toHaveLength(1);
    expect(again.fresh).toEqual([]);
  });

  it('says nothing when a resync brings what she already had', () => {
    const baseline = read(EMPTY_RECEIVED, [asks]);
    const resync = read(baseline.memory, [asks, orderOf(2, T2, ANA_ID, [])]);
    expect(resync.shown).toEqual([]);
    expect(resync.fresh).toEqual([]);
  });

  it('says nothing for a hand-over that happened long before it reached this tablet', () => {
    const baseline = read(EMPTY_RECEIVED, []);
    const old = orderOf(5, T5, BETO_ID, [handOver(ANA_ID, ANA_ID, BETO_ID, -120)]);
    expect(read(baseline.memory, [old]).fresh).toEqual([]);
  });

  it('says nothing for a table she took for herself after the first reading', () => {
    const baseline = read(EMPTY_RECEIVED, []);
    const mine = orderOf(5, T5, BETO_ID, [handOver(BETO_ID, ANA_ID, BETO_ID, 4)]);
    const step = read(baseline.memory, [mine]);
    expect(step.shown).toEqual([]);
    expect(step.fresh).toEqual([]);
  });

  it('needs no notice for the table she is inside, and lets go of it once she opens it', () => {
    const baseline = read(EMPTY_RECEIVED, []);
    const inside = read(baseline.memory, [asks], asks.table_id);
    expect(inside.shown).toEqual([]);
    expect(inside.fresh).toEqual([]);
    const arrived = read(baseline.memory, [asks]);
    const opened = read(arrived.memory, [asks], asks.table_id);
    expect(opened.shown).toEqual([]);
    // She leaves it again: it does not come back.
    expect(read(opened.memory, [asks]).shown).toEqual([]);
  });

  it('lets go when the table is no longer hers, and tells again for a second hand-over', () => {
    const baseline = read(EMPTY_RECEIVED, []);
    const arrived = read(baseline.memory, [asks]);
    const gone = orderOf(5, T5, ANA_ID, [
      ...(asks.events ?? []),
      handOver(BETO_ID, BETO_ID, ANA_ID, 5),
    ]);
    expect(read(arrived.memory, [gone]).shown).toEqual([]);
    const back = orderOf(5, T5, BETO_ID, [
      ...(gone.events ?? []),
      handOver(ANA_ID, ANA_ID, BETO_ID, 6),
    ]);
    expect(read(arrived.memory, [back], null, NOW + MINUTE).fresh).toHaveLength(1);
  });
});

describe('a tap on the notice', () => {
  const [a, b] = ['5', '2'].map((label, i) => ({
    tableId: id(430 + i),
    label,
    orderId: id(440 + i),
    eventId: id(450 + i),
    at: 0,
    from: 'Ana',
    unsent: 0,
  }));

  it('takes only the notice away: the other tables stay marked for their tiles', () => {
    if (a === undefined || b === undefined) throw new Error('fixture');
    expect(noticeTables([a, b], new Set())).toEqual([a, b]);
    expect(noticeTables([a, b], new Set([a.eventId, b.eventId]))).toEqual([]);
    expect(noticeTables([a, b], new Set([a.eventId]))).toEqual([b]);
  });
});

describe('the words', () => {
  const one = {
    tableId: T5.id,
    label: '5',
    orderId: id(1),
    eventId: id(2),
    at: 0,
    from: 'Ana',
    unsent: 0,
  };

  it('names the giver and the table', () => {
    expect(receivedLine([one])).toBe('Ana te pasó la Mesa 5');
  });

  it('adds the unsent dishes that came with it', () => {
    expect(receivedLine([{ ...one, unsent: 1 }])).toBe('Ana te pasó la Mesa 5 · 1 sin enviar');
    expect(receivedLine([{ ...one, unsent: 3 }])).toBe('Ana te pasó la Mesa 5 · 3 sin enviar');
  });

  it('counts tables when several came', () => {
    const two = { ...one, label: '2', eventId: id(3) };
    expect(receivedLine([one, two])).toBe('Ana te pasó 2 mesas');
    expect(receivedLine([one, { ...two, from: 'Beto' }])).toBe('Te pasaron 2 mesas');
    expect(receivedLine([])).toBeNull();
  });

  it('does not name a giver the device does not know', () => {
    expect(receivedLine([{ ...one, from: null }])).toBe('Te pasaron la Mesa 5');
  });
});
