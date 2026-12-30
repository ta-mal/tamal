import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenMissingOf } from './kitchenWait';

/**
 * TM-1963 (proposed, recommended default, waiter loop r85): the Cobrar sheet says how many sent
 * dishes the kitchen has not marked done. A sent dish not ready counts; a voided, ready or served
 * one does not. Fixed clocks: `T0_MS` plus whole minutes.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const BAR = id(701);
const STATIONS = [
  { id: KITCHEN, name: 'Cocina', kind: 'kitchen' },
  { id: BAR, name: 'Barra', kind: 'bar' },
] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const line = (n: number) => id(900 + n);

let serial = 0;
const ev = (kind: string, minutes: number, data: Record<string, unknown>): OrderEvent =>
  ({
    id: id(8100 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data,
  }) as unknown as OrderEvent;
const sent = (lines: number[], station = KITCHEN) =>
  ev('sent', 5, { station_id: station, line_ids: lines.map(line) });
const ready = (lines: number[]) =>
  ev('kitchen_ready', 9, { station_id: KITCHEN, line_ids: lines.map(line) });
const served = (lines: number[]) => ev('served', 11, { line_ids: lines.map(line) });

/** An order with `count` dishes sent at minute 5 and these events. */
function orderOf(count: number, events: OrderEvent[], voided: number[] = []): Order {
  const lines = Array.from({ length: count }, (_, index) =>
    lineOf(index + 1, `Plato ${index + 1}`, 5000, {
      sent_at: at(5),
      ...(voided.includes(index + 1) ? { void: { at: at(7) } } : {}),
    } as object),
  );
  return { ...openOrderOf(1, { lines }), events };
}

const missing = (order: Order) =>
  kitchenMissingOf([order], T0_MS + 20 * MINUTE, { stations: STATIONS, kitchen: STAFF });

describe('the dishes the kitchen has not finished (TM-1963)', () => {
  it('counts every sent dish the kitchen has not marked done', () => {
    expect(missing(orderOf(2, [sent([1, 2])]))).toBe(2);
  });

  it('does not count a dish marked Listo', () => {
    expect(missing(orderOf(2, [sent([1, 2]), ready([1])]))).toBe(1);
    expect(missing(orderOf(2, [sent([1, 2]), ready([1, 2])]))).toBe(0);
  });

  it('does not count a dish served or voided', () => {
    expect(missing(orderOf(3, [sent([1, 2, 3]), served([1])], [2]))).toBe(1);
  });

  it('is 0 when nothing was sent, and a bar drink never counts', () => {
    expect(missing(orderOf(1, []))).toBe(0);
    expect(missing(orderOf(1, [sent([1], BAR)]))).toBe(0);
  });
});
