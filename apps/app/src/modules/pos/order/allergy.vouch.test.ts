import type { Order, OrderEvent, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { checkedAllergies, marksReady, vouchedIds } from './allergy';

/**
 * #1580 (proposed, recommended default): a manager vouches for an event the server marked
 * `unproven` with an `event_vouched` naming it. The marked event keeps its mark (set once); it
 * counts again while the order holds a vouch the server did not mark. Events are added by id, so
 * any order of arrival gives the same answer. Fixed instants only.
 */

const KITCHEN = new Map([['cook', true]]);
const DISH = 'line-1';
const order = (events: OrderEvent[]) =>
  ({
    lines: [{ id: DISH, allergy: { allergens: ['peanut'], other: false } } as OrderLine],
    events,
  }) as Pick<Order, 'lines' | 'events'>;
const checked: OrderEvent = {
  id: 'check-1',
  kind: 'allergy_checked',
  at: '2026-12-26T14:05:00Z',
  by: 'cook',
  device_id: 'd',
  data: { station_id: 's', line_ids: [DISH] },
  unproven: true,
};
const vouch = (unproven?: boolean, named = 'check-1'): OrderEvent => ({
  id: `vouch-${named}-${String(unproven)}`,
  kind: 'event_vouched',
  at: '2026-12-26T14:30:00Z',
  by: 'cook',
  authorized_by: 'manager',
  authorization_proof: 'p',
  device_id: 'd',
  data: { event_id: named, cycle: 0 },
  ...(unproven === undefined ? {} : { unproven }),
});

describe('a manager vouching for a marked kitchen event', () => {
  it('makes a marked "Revisado" check the dish at its own time, in any order', () => {
    expect(checkedAllergies(order([checked]), KITCHEN)).toEqual(new Map());
    const want = new Map([[DISH, checked.at]]);
    expect(checkedAllergies(order([checked, vouch()]), KITCHEN)).toEqual(want);
    expect(checkedAllergies(order([vouch(false), checked]), KITCHEN)).toEqual(want);
  });

  it('never through a vouch the server marked, or one naming another event', () => {
    expect(checkedAllergies(order([checked, vouch(true)]), KITCHEN)).toEqual(new Map());
    expect(checkedAllergies(order([checked, vouch(false, 'other')]), KITCHEN)).toEqual(new Map());
  });

  it('makes a marked "Listo" count, still not one by a person without pos.kitchen', () => {
    const ready = { ...checked, id: 'ready-1', kind: 'kitchen_ready' } as OrderEvent;
    const vouched = vouchedIds(order([vouch(false, 'ready-1')]));
    expect(marksReady(ready, KITCHEN)).toBe(false);
    expect(marksReady(ready, KITCHEN, vouched)).toBe(true);
    expect(marksReady(ready, new Map([['cook', false]]), vouched)).toBe(false);
  });
});
