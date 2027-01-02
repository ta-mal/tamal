import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { S } from '../../../strings';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { READY_LATE_MIN, readyAgeOf } from './readyAge';

/**
 * TM-2309 (proposed, recommended default, blind loop r163): how long a finished order has waited
 * on the pass, counted from the last dish's "Listo" as the order's own events record it (never
 * this tablet's clock), amber from READY_LATE_MIN. Fixed clocks only: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const kitchen = { stations: STATIONS, kitchen: new Map([[COOK, true]]) };
const on = (minutes: number) => T0_MS + minutes * MINUTE;

let serial = 0;
const ev = (kind: string, minutes: number, lineIds: string[], extra: object = {}) =>
  ({
    id: id(8400 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data: { station_id: KITCHEN, line_ids: lineIds },
    ...extra,
  }) as unknown as OrderEvent;

/** Two dishes sent at minute 5; each "Listo" is `[dish index, minute]`. */
function order(readies: [number, number][], extra: object = {}): Order {
  const lines = [0, 1].map((i) => lineOf(50 + i, `Plato ${i}`, 8500, { sent_at: at(5) }));
  const ids = lines.map((line) => line.id);
  return {
    ...openOrderOf(5, { channel: 'takeout', lines }),
    events: [
      ev('sent', 5, ids),
      ...readies.map(([dish, minute]) => ev('kitchen_ready', minute, [ids[dish] ?? ''])),
    ],
    ...extra,
  };
}

describe('readyAgeOf', () => {
  it('counts whole minutes from the Listo, amber at the limit', () => {
    const done = order([
      [0, 12],
      [1, 12],
    ]);
    expect(readyAgeOf([done], on(12), kitchen)).toEqual({ minutes: 0, late: false });
    expect(readyAgeOf([done], on(12 + READY_LATE_MIN - 1), kitchen)).toEqual({
      minutes: READY_LATE_MIN - 1,
      late: false,
    });
    expect(readyAgeOf([done], on(12 + READY_LATE_MIN), kitchen)).toEqual({
      minutes: READY_LATE_MIN,
      late: true,
    });
    expect(readyAgeOf([done], on(12 + 40), kitchen)).toEqual({ minutes: 40, late: true });
  });

  it('the limit is ten minutes', () => {
    expect(READY_LATE_MIN).toBe(10);
  });

  it('counts from the LAST dish marked Listo, not the first', () => {
    const done = order([
      [0, 8],
      [1, 20],
    ]);
    expect(readyAgeOf([done], on(25), kitchen)).toEqual({ minutes: 5, late: false });
  });

  it('is null while a dish is still cooking, and with nothing sent', () => {
    expect(readyAgeOf([order([[0, 8]])], on(30), kitchen)).toBeNull();
    expect(readyAgeOf([openOrderOf(9, { channel: 'takeout' })], on(30), kitchen)).toBeNull();
  });

  it('ignores a Listo the server could not prove, like the pill does', () => {
    const lines = order([]).lines ?? [];
    const ids = lines.map((line) => line.id);
    const odd: Order = {
      ...order([]),
      events: [ev('sent', 5, ids), ev('kitchen_ready', 12, ids, { unproven: true })],
    };
    expect(readyAgeOf([odd], on(30), kitchen)).toBeNull();
  });

  it('starts again at a later Listo after a recall', () => {
    const base = order([
      [0, 10],
      [1, 10],
    ]);
    const first = (base.events ?? []).find((e) => e.kind === 'kitchen_ready');
    const ids = (base.lines ?? []).map((line) => line.id);
    const again: Order = {
      ...base,
      events: [
        ...(base.events ?? []),
        ev('kitchen_recalled', 15, [], { data: { station_id: KITCHEN, event_ids: [first?.id] } }),
        ev('kitchen_ready', 30, [ids[0] ?? '']),
      ],
    };
    expect(readyAgeOf([again], on(33), kitchen)).toEqual({ minutes: 3, late: false });
  });

  it('never reads negative when the stamp is ahead of now', () => {
    const done = order([
      [0, 50],
      [1, 50],
    ]);
    expect(readyAgeOf([done], on(30), kitchen)).toEqual({ minutes: 0, late: false });
  });
});

describe('the words', () => {
  it('"Lista hace N min", in hours past the hour, with a spoken form', () => {
    expect(S.pos.kitchen.readyAge(0)).toBe('Lista hace 0 min');
    expect(S.pos.kitchen.readyAge(25)).toBe('Lista hace 25 min');
    expect(S.pos.kitchen.readyAge(75)).toBe('Lista hace 1 h 15');
    expect(S.pos.kitchen.readyAgeSpoken(1, false)).toBe('Lista hace 1 minuto');
    expect(S.pos.kitchen.readyAgeSpoken(25, true)).toBe('Lista hace 25 minutos, se enfría');
  });
});
