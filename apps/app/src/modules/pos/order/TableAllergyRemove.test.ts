import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { removablesOf } from './TableAllergyRemove';

// TM-2089: a clear of this tablet is "pending" only while the server has not answered it; once it
// answered and the clear still does not count, the chip gets its "×" back (a manager again).

const DEVICE = 'dev-1';
const MARK_ID = '00000000-0000-7000-8000-000000000001';
const mark = {
  id: MARK_ID,
  kind: 'table_allergy',
  at: '2026-12-29T18:00:00.000Z',
  by: 'a',
  device_id: DEVICE,
  note: null,
  data: { allergens: ['tree_nuts'] },
} as unknown as OrderEvent;
const clear = (extra: Partial<OrderEvent>): OrderEvent =>
  ({
    id: 'clear-1',
    kind: 'table_allergy_cleared',
    at: '2026-12-29T18:01:00.000Z',
    by: 'a',
    authorized_by: 'm',
    device_id: DEVICE,
    note: null,
    data: { event_ids: [MARK_ID], allergens: ['tree_nuts'] },
    ...extra,
  }) as unknown as OrderEvent;
const order = (events: OrderEvent[]): Order => ({ events }) as unknown as Order;

describe('which marked chips wait for the server, and which came back unconfirmed', () => {
  it('pending while the order still waits to be answered: no ×, no unconfirmed line', () => {
    const [nuts] = removablesOf(order([mark, clear({ unproven: true })]), DEVICE, true);
    expect(nuts).toMatchObject({ name: 'Nueces', pending: true, unconfirmed: false });
  });

  it('answered but marked by the server: the × is back and it says it was not confirmed', () => {
    const [nuts] = removablesOf(order([mark, clear({ unproven: true })]), DEVICE, false);
    expect(nuts).toMatchObject({ name: 'Nueces', pending: false, unconfirmed: true });
    // Also a clear another tablet made and the server marked.
    const [other] = removablesOf(
      order([mark, clear({ unproven: true, device_id: 'dev-2' })]),
      DEVICE,
      false,
    );
    expect(other).toMatchObject({ pending: false, unconfirmed: true });
  });

  it('a clear a manager vouched for counts: nothing is pending or unconfirmed', () => {
    const vouch = {
      id: 'v1',
      kind: 'event_vouched',
      at: '2026-12-29T18:02:00.000Z',
      by: 'm',
      data: { event_id: 'clear-1' },
    } as unknown as OrderEvent;
    expect(removablesOf(order([mark, clear({ unproven: true }), vouch]), DEVICE, false)).toEqual(
      [],
    );
  });
});
