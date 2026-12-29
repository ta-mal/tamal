import { centavos, type MenuItem, type ModifierGroup } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addedRow } from './addedRow';
import { ticketRows } from './lines';

/** #2078: after a tap that merged, the notice and "Deshacer" point at the row that took it. */

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-29T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const TORTILLA: ModifierGroup = {
  id: id(620),
  name: 'Elige tortilla',
  min_select: 1,
  max_select: 1,
  version: 1,
  options: [
    { id: id(621), name: 'Maíz', price_delta: centavos(0) },
    { id: id(622), name: 'Harina', price_delta: centavos(0) },
  ],
};
const TACOS: MenuItem = { ...PASTOR, modifier_group_ids: [TORTILLA.id] };

describe('the row a tap landed on', () => {
  it('is the merged row, not the last row of the dish (Maíz, Harina, Maíz)', () => {
    let order = openOrder(
      { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
      ana(),
    );
    const ring = (tap: number, optionId: string) => {
      order = addLine(
        order,
        { item: TACOS, groups: [TORTILLA], options: [{ optionId }], merge: true },
        ana(tap),
      );
    };
    ring(1, id(621));
    ring(2, id(622));
    ring(3, id(621));
    const row = addedRow(ticketRows(order), TACOS.id);
    expect(row?.line.qty).toBe('2');
    expect(row?.line.modifiers?.[0]?.name).toBe('Maíz');
  });
});
