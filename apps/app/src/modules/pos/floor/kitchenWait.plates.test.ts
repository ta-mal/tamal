import type { Order, OrderEvent, OrderLine, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { kitchenWaitOf } from './kitchenWait';
import { lineOf, MINUTE, openOrderOf, T0_MS } from './orders.testing';

/** #1726: "3 × Taco" is 3 plates in "listos" too, and 0.5 kg of a dish by weight is 1. */
const at = (minutes: number) => new Date(T0_MS + minutes * MINUTE).toISOString();
const KITCHEN = id(700);
const STATIONS = [{ id: KITCHEN, name: 'Cocina', kind: 'kitchen' }] as unknown as Station[];
const COOK = id(310);
const STAFF = new Map([[COOK, true]]);
const ev = (n: number, kind: string, minutes: number, lineIds: string[]) =>
  ({
    id: id(8800 + n),
    kind,
    at: at(minutes),
    by: COOK,
    data: { station_id: KITCHEN, line_ids: lineIds },
  }) as unknown as OrderEvent;

const orderOf = (events: OrderEvent[]): Order => {
  const lines = [
    lineOf(1, 'Taco', 2500, { qty: '3.000' as unknown as OrderLine['qty'], sent_at: at(5) }),
    lineOf(2, 'Arrachera', 9000, {
      qty: '0.500' as unknown as OrderLine['qty'],
      sold_by_weight: true,
      sent_at: at(5),
    }),
  ];
  return { ...openOrderOf(1, { lines }), events };
};

describe('"listos" counts plates (#1726)', () => {
  it('3 × Taco done is 3 of 4; the half kilo is one plate', () => {
    const sent = ev(1, 'sent', 5, [lineOf(1, 'Taco', 2500).id, lineOf(2, 'Arrachera', 9000).id]);
    const done = ev(2, 'kitchen_ready', 12, [lineOf(1, 'Taco', 2500).id]);
    expect(
      kitchenWaitOf([orderOf([sent, done])], T0_MS + 20 * MINUTE, {
        stations: STATIONS,
        kitchen: STAFF,
      }),
    ).toMatchObject({ state: 'waiting', done: { ready: 3, total: 4 } });
  });
});
