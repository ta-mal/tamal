import type { Order, OrderEvent, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';
import { kitchenWaitOf } from './kitchenWait';

/**
 * #1580 (proposed, recommended default): the tile ignores a `served` the server marked
 * `unproven` the way it ignores a marked "Listo" (#1575), and counts either again once a manager
 * vouched for it (`event_vouched`, not itself marked). Fixed clocks only.
 */

const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const DISH = id(901);

const ev = (n: number, kind: string, minutes: number, data: object, unproven?: boolean) =>
  ({
    id: id(8200 + n),
    kind,
    at: at(minutes),
    by: COOK,
    data,
    ...(unproven === undefined ? {} : { unproven }),
  }) as unknown as OrderEvent;
const sent = ev(1, 'sent', 5, { station_id: KITCHEN, line_ids: [DISH] });
const ready = (unproven?: boolean) =>
  ev(2, 'kitchen_ready', 12, { station_id: KITCHEN, line_ids: [DISH] }, unproven);
const served = (unproven?: boolean) => ev(3, 'served', 14, { line_ids: [DISH] }, unproven);
const vouch = (named: OrderEvent, unproven?: boolean) =>
  ev(20, 'event_vouched', 16, { event_id: named.id, cycle: 0 }, unproven);

const tile = (events: OrderEvent[]) => {
  const lines = [lineOf(1, 'Plato 1', 5000, { sent_at: at(5) })];
  const order: Order = { ...openOrderOf(1, { lines }), events };
  return kitchenWaitOf([order], T0_MS + 20 * MINUTE, { stations: STATIONS, kitchen: STAFF })?.state;
};

describe('a marked served on the tile', () => {
  it('does not take the dish off the tile', () => {
    expect(tile([sent, ready(), served()])).toBeUndefined();
    expect(tile([sent, ready(), served(true)])).toBe('ready');
  });

  it('counts once a manager vouched for it, in any order of arrival', () => {
    const marked = served(true);
    expect(tile([sent, ready(), marked, vouch(marked)])).toBeUndefined();
    expect(tile([vouch(marked, false), marked, ready(), sent])).toBeUndefined();
    expect(tile([sent, ready(), marked, vouch(marked, true)])).toBe('ready');
  });

  it('a vouched "Listo" counts too', () => {
    const marked = ready(true);
    expect(tile([sent, marked])).toBe('waiting');
    expect(tile([sent, marked, vouch(marked)])).toBe('ready');
  });
});
