import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { S } from '../../../strings';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf, servedTargets } from './kitchenWait';

/**
 * #1543: the tile's "Lista para servir" ends with a `served` mark, and only stations of kind
 * kitchen count toward the wait. Always against fixed clocks: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>): OrderEvent =>
  ({ id: id(8000 + (serial += 1)), kind, at: at(minutes), data }) as unknown as OrderEvent;
const sent = (minutes: number, station: string, lines: number[]) =>
  ev('sent', minutes, { station_id: station, line_ids: lines.map(line) });
const ready = (minutes: number, station: string, lines: number[]) =>
  ev('kitchen_ready', minutes, { station_id: station, line_ids: lines.map(line) });
const served = (minutes: number, lines: number[]) =>
  ev('served', minutes, { line_ids: lines.map(line) });

/** An order with lines 1..n, each sent at the minute given, and these events. */
function orderOf(sends: number[], events: OrderEvent[], n = 1): Order {
  const lines = sends.map((minute, index) =>
    lineOf(index + 1, `Plato ${index + 1}`, 5000, { sent_at: at(minute) }),
  );
  return { ...openOrderOf(n, { lines }), events };
}

const now = (minutes: number) => T0_MS + minutes * MINUTE;

describe('a served mark ends "Lista para servir"', () => {
  it('clears the chip once the ready dishes are marked served', () => {
    const before = orderOf([5], [sent(5, KITCHEN, [1]), ready(12, KITCHEN, [1])]);
    expect(kitchenWaitOf([before], now(20), { stations: STATIONS })).toEqual({ state: 'ready' });
    const after = { ...before, events: [...(before.events ?? []), served(14, [1])] };
    expect(kitchenWaitOf([after], now(20), { stations: STATIONS })).toBeNull();
  });

  it('a dish sent after the served mark starts the clock again, from its own send', () => {
    const order = orderOf(
      [5, 30],
      [sent(5, KITCHEN, [1]), ready(12, KITCHEN, [1]), served(14, [1]), sent(30, KITCHEN, [2])],
    );
    expect(kitchenWaitOf([order], now(33), { stations: STATIONS })).toEqual({
      state: 'waiting',
      minutes: 3,
      slow: false,
    });
  });

  it('a served mark on this tablet not yet saved (the Deshacer window) clears it too', () => {
    const order = orderOf([5], [sent(5, KITCHEN, [1]), ready(12, KITCHEN, [1])]);
    const held = new Set([line(1)]);
    expect(kitchenWaitOf([order], now(20), { stations: STATIONS, served: held })).toBeNull();
  });

  it('two tablets that both mark it, in either order of arrival, end the same', () => {
    const base = [sent(5, KITCHEN, [1, 2]), ready(12, KITCHEN, [1, 2])];
    const fromA = served(14, [1]);
    const fromB = served(16, [1, 2]);
    const aThenB = orderOf([5, 5], [...base, fromA, fromB]);
    const bThenA = orderOf([5, 5], [...base, fromB, fromA]);
    expect(kitchenWaitOf([aThenB], now(20), { stations: STATIONS })).toBeNull();
    expect(kitchenWaitOf([bThenA], now(20), { stations: STATIONS })).toBeNull();
    expect(servedTargets([aThenB], now(20), STATIONS)).toEqual([]);
    expect(servedTargets([bThenA], now(20), STATIONS)).toEqual([]);
  });
});

describe('only stations of kind kitchen count', () => {
  it('a bar drink nobody marks Listo does not keep "En cocina" up', () => {
    const order = orderOf([5], [sent(5, BAR, [1])]);
    expect(kitchenWaitOf([order], now(40), { stations: STATIONS })).toBeNull();
  });

  it('a bar drink with no Listo does not block "Lista para servir"', () => {
    const order = orderOf(
      [5, 5],
      [sent(5, KITCHEN, [1]), sent(5, BAR, [2]), ready(12, KITCHEN, [1])],
    );
    expect(kitchenWaitOf([order], now(20), { stations: STATIONS })).toEqual({ state: 'ready' });
  });

  it('a sent event that names no station counts, as Cocina lists it under the kitchen', () => {
    const order = orderOf([5], [ev('sent', 5, { line_ids: [line(1)] })]);
    expect(kitchenWaitOf([order], now(9), { stations: STATIONS })).toMatchObject({
      state: 'waiting',
      minutes: 4,
    });
  });

  it('with no stations known every ticket counts, as before', () => {
    const order = orderOf([5], [sent(5, BAR, [1])]);
    expect(kitchenWaitOf([order], now(9), { stations: [] })).toMatchObject({ state: 'waiting' });
    expect(kitchenWaitOf([order], now(9))).toMatchObject({ state: 'waiting' });
  });
});

describe('servedTargets: what one tap marks served', () => {
  it('names the ready kitchen dishes of each order of the table, not the bar or served ones', () => {
    const one = orderOf(
      [5, 5, 5],
      [sent(5, KITCHEN, [1, 2]), sent(5, BAR, [3]), ready(12, KITCHEN, [1, 2]), served(13, [1])],
      1,
    );
    const two = orderOf([6], [sent(6, KITCHEN, [1]), ready(12, KITCHEN, [1])], 2);
    expect(servedTargets([one, two], now(20), STATIONS)).toEqual([
      { orderId: one.id, lineIds: [line(2)] },
      { orderId: two.id, lineIds: [line(1)] },
    ]);
  });

  it('names nothing while a dish is still in the kitchen', () => {
    const order = orderOf([5, 5], [sent(5, KITCHEN, [1, 2]), ready(12, KITCHEN, [1])]);
    expect(servedTargets([order], now(20), STATIONS)).toEqual([]);
  });
});

describe('the words', () => {
  it('the chip is a button that says what a tap does, and the notice repeats the verb', () => {
    expect(S.pos.kitchen.serveSpoken('4')).toBe(
      'Mesa 4, Lista para servir. Toca cuando la sirvas.',
    );
    expect(S.pos.kitchen.served('4')).toBe('Mesa 4: servida.');
  });
});
