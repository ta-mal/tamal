import type { Order, OrderEvent } from '@tamal/api-client';
import { tableAllergyOf } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { rescueOne } from './foldRescue';
import { type Actor, addLine, openOrder } from './orderDocs';

/**
 * #1775 (review round 3): a waiter marks "Alergia en la mesa" on a bill another tablet is folding
 * away at that moment. Once this tablet sees the bill cancelled, merged into the open one, it
 * carries the marks it wrote there onto the open bill, so the table's dishes keep the allergy.
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-27T18:00:00Z');
const TABLE = { id: id(601), label: '3' };
const DEVICE_A = id(900);
const DEVICE_C = id(902);
const C: Actor = { by: id(300), deviceId: DEVICE_C, now: T + 60_000 };

const event = (n: number, kind: string, device: string, data: Record<string, unknown>) =>
  ({
    id: id(970 + n),
    kind,
    at: new Date(T + 2000 + n).toISOString(),
    by: id(300),
    device_id: device,
    note: null,
    data,
  }) as unknown as OrderEvent;

/** The open bill A, and bill B folded into it by tablet A, holding `events` too. */
function bills(events: OrderEvent[]): { open: Order; folded: Order } {
  const a = { ...C, deviceId: DEVICE_A, now: T };
  const open = addLine(
    openOrder({ location: LOCATION, folio: 'A-0001', table: TABLE }, a),
    { item: PASTOR },
    { ...a, now: T + 1000 },
  );
  const b = openOrder({ location: LOCATION, folio: 'B-0001', table: TABLE }, { ...C, now: T });
  const folded: Order = {
    ...b,
    status: 'cancelled',
    merged_into_order_id: open.id,
    cancelled_at: new Date(T + 3000).toISOString(),
    events: [...(b.events ?? []), event(1, 'cancelled', DEVICE_A, { reason: 'merged' }), ...events],
  };
  return { open, folded };
}

const reader = (open: Order) => (orderId: string) =>
  Promise.resolve(orderId === open.id ? open : null);

describe('a table allergy marked on a bill folded away at that moment (#1775)', () => {
  it('is carried by the tablet that wrote it onto the open bill, once', async () => {
    const mark = {
      ...event(2, 'table_allergy', DEVICE_C, { allergens: ['peanut'] }),
      note: 'Fresa',
    };
    const { open, folded } = bills([mark]);
    const moved = await rescueOne(reader(open), folded, C);
    expect(moved?.target.id).toBe(open.id);
    expect(tableAllergyOf(moved?.target ?? open)).toMatchObject({
      allergens: ['peanut'],
      others: ['Fresa'],
    });
    // Seen again, the open bill already says it: nothing more is written.
    expect(await rescueOne(reader(moved?.target ?? open), folded, C)).toBeNull();
  });

  it("is left to the tablet that wrote it: another tablet's mark is not carried here", async () => {
    const mark = event(2, 'table_allergy', DEVICE_A, { allergens: ['peanut'] });
    const { open, folded } = bills([mark]);
    expect(await rescueOne(reader(open), folded, C)).toBeNull();
  });
});
