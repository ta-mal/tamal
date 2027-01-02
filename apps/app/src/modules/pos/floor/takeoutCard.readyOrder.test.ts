import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { takeoutsReadyFirst } from './takeoutCard';

/**
 * TM-2309 (proposed, recommended default, blind loop r163): the ready take-out cards sort the bag
 * that has waited longest first; a card with no Listo time read comes last among the ready ones.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const kitchen = { stations: STATIONS, kitchen: new Map([[COOK, true]]) };
let serial = 0;

const ev = (kind: string, minutes: number, lineIds: string[]) =>
  ({
    id: id(8600 + (serial += 1)),
    kind,
    at: at(minutes),
    by: COOK,
    data: { station_id: KITCHEN, line_ids: lineIds },
  }) as unknown as OrderEvent;

/** A take-out sent at minute 1, Listo at `readyAt` (null: still cooking). */
function takeout(n: number, readyAt: number | null): Order {
  const line = lineOf(n * 10, 'Gringa', 8500, { sent_at: at(1) });
  const events = [ev('sent', 1, [line.id])];
  if (readyAt !== null) events.push(ev('kitchen_ready', readyAt, [line.id]));
  return { ...openOrderOf(n, { channel: 'takeout', lines: [line] }), events };
}

describe('takeoutsReadyFirst, oldest ready first', () => {
  it('puts the bag that has sat longest on top, then the ones still cooking', () => {
    const orders = [takeout(1, 20), takeout(2, null), takeout(3, 5), takeout(4, 12)];
    const { ordered } = takeoutsReadyFirst(orders, T0_MS + 30 * MINUTE, kitchen);
    expect(ordered.map((order) => order.id)).toEqual([3, 4, 1, 2].map((n) => orders[n - 1]?.id));
  });
});
