import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import type { KeyValue } from '../print/config';
import {
  addAllergyOwed,
  clearCounts,
  dueClears,
  readAllergyOwed,
  removeAllergyOwed,
  staleClears,
} from './allergyClearOwed';

// TM-2089: the correction slips owed to the stations once the server confirmed a clear.

function memory(): KeyValue {
  const data = new Map<string, string>();
  return { get: (key) => data.get(key) ?? null, set: (key, value) => void data.set(key, value) };
}

const clear = (id: string, unproven?: boolean): OrderEvent =>
  ({
    id,
    kind: 'table_allergy_cleared',
    at: '2026-12-29T18:00:00.000Z',
    by: 'a',
    ...(unproven === undefined ? {} : { unproven }),
    data: {},
  }) as unknown as OrderEvent;
const vouch = (of: string): OrderEvent =>
  ({
    id: `v-${of}`,
    kind: 'event_vouched',
    at: '2026-12-29T18:01:00.000Z',
    by: 'm',
    data: { event_id: of },
  }) as unknown as OrderEvent;
const order = (id: string, events: OrderEvent[], status = 'open'): Order =>
  ({ id, status, events }) as unknown as Order;

describe('the allergy correction slips owed (TM-2089)', () => {
  it('remembers what was added and forgets what was removed', () => {
    const store = memory();
    addAllergyOwed(['a', 'b'], store);
    removeAllergyOwed('a', store);
    expect([...readAllergyOwed(store)]).toEqual(['b']);
  });

  it('a clear counts once the server did not mark it, or a manager vouched for it', () => {
    expect(clearCounts(order('o', [clear('c1', true)]), 'c1')).toBe(false);
    expect(clearCounts(order('o', [clear('c1', false)]), 'c1')).toBe(true);
    expect(clearCounts(order('o', [clear('c1')]), 'c1')).toBe(true);
    expect(clearCounts(order('o', [clear('c1', true), vouch('c1')]), 'c1')).toBe(true);
    expect(clearCounts(order('o', []), 'c1')).toBe(false);
  });

  it('is due only while its order holds it counting; stale when no live order has it', () => {
    const orders = [
      order('o1', [clear('c1', true)]),
      order('o2', [clear('c2', false)]),
      order('o3', [clear('c3')], 'cancelled'),
    ];
    const owed = new Set(['c1', 'c2', 'c3', 'c4']);
    expect(dueClears(orders, owed)).toEqual([{ orderId: 'o2', eventId: 'c2' }]);
    expect(staleClears(orders, owed).sort()).toEqual(['c3', 'c4']);
  });
});
