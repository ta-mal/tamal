import type { Order } from '@tamal/api-client';
import { tableAllergyCorrectionsOf, tableAllergyOf } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, eventOf, openOrder, saved } from './orderDocs';
import {
  mayClearWithoutManager,
  recordTableAllergy,
  recordTableAllergyClear,
} from './tableAllergyDocs';

// TM-2089 (proposed, recommended default, waiter loop r111): taking a table's allergy off.

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-29T18:00:00Z');
const ANA: Actor = { by: id(300), deviceId: id(900), now: T };
const later = (n: number): Actor => ({ ...ANA, now: T + n * 1000 });
const MARISOL = id(301);

function marked(): Order {
  const open = addLine(
    openOrder({ location: LOCATION, folio: 'A-0001', table: { id: id(601), label: '3' } }, ANA),
    { item: PASTOR },
    later(1),
  );
  return recordTableAllergy(open, { allergens: ['tree_nuts'], other: 'Fresa' }, later(2));
}

const sentOrder = (order: Order): Order =>
  saved(order, new Date(T + 3000).toISOString(), {}, [
    eventOf('sent', later(3), new Date(T + 3000).toISOString(), { line_ids: [] }),
  ]);

describe('recordTableAllergyClear (TM-2089)', () => {
  it('before a send takes it off with no manager: one event naming every mark', () => {
    const order = marked();
    expect(mayClearWithoutManager(order)).toBe(true);
    const after = recordTableAllergyClear(
      order,
      { allergens: ['tree_nuts'], others: [] },
      later(4),
    );
    const clear = after.events?.at(-1);
    expect(clear?.kind).toBe('table_allergy_cleared');
    expect(clear?.authorized_by ?? null).toBeNull();
    expect(clear?.data?.event_ids).toEqual(tableAllergyOf(order)?.ids);
    expect(clear?.data?.allergens).toEqual(['tree_nuts']);
    expect(tableAllergyOf(after)?.allergens).toEqual([]);
    expect(tableAllergyOf(after)?.others).toEqual(['Fresa']);
    expect(tableAllergyCorrectionsOf(after).allergens).toEqual([]);
  });

  it('after a send carries the manager, the proof and the order cycle, and reads as a correction', () => {
    const order = sentOrder(marked());
    expect(mayClearWithoutManager(order)).toBe(false);
    const after = recordTableAllergyClear(
      order,
      { allergens: ['tree_nuts'], others: ['fresa'] },
      later(4),
      { id: MARISOL, proof: 'PROOF', eventId: id(990) },
    );
    const clear = after.events?.at(-1);
    expect(clear).toMatchObject({
      id: id(990),
      authorized_by: MARISOL,
      authorization_proof: 'PROOF',
      note: 'fresa',
      data: { allergens: ['tree_nuts'], cycle: 0 },
    });
    // Written `unproven`: it takes no effect here until the server answers (its pull replaces the
    // event with `unproven: false` and it starts counting).
    expect(clear?.unproven).toBe(true);
    expect(tableAllergyOf(after)?.allergens).toEqual(['tree_nuts']);
    expect(tableAllergyCorrectionsOf(after)).toEqual({ allergens: [], others: [] });
    const answered: Order = {
      ...after,
      events: (after.events ?? []).map((e) => (e.id === id(990) ? { ...e, unproven: false } : e)),
    };
    expect(tableAllergyOf(answered)).toBeNull();
    expect(tableAllergyCorrectionsOf(answered)).toEqual({
      allergens: ['tree_nuts'],
      others: ['fresa'],
    });
  });

  it('with nothing of it marked comes back as it was', () => {
    const order = marked();
    expect(
      recordTableAllergyClear(order, { allergens: ['milk'], others: ['Kiwi'] }, later(4)),
    ).toBe(order);
  });
});
