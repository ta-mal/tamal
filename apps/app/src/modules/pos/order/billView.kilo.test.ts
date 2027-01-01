import type { MenuItem, Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID } from '../../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { billView } from './billView';

/**
 * TM-2102 (proposed, recommended default, waiter loop r115): the bill on screen says the price
 * per kilo under a weighed dish ("3.5 kg Arrachera al kilo $1,680.00", "$480.00 por kilo"), so
 * the guest can check the weight against the menu, as the paper bill does.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const ana = (offset = 0): Actor => ({
  by: id(300),
  deviceId: id(900),
  now: Date.parse('2026-12-29T18:00:00Z') + offset,
});
const ARRACHERA = {
  ...GRINGA,
  id: id(777),
  name: 'Arrachera al kilo',
  price: 48000,
  sold_by_weight: true,
} as MenuItem;

function weighed(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0002', table: { id: id(404), label: '2' } },
    ana(),
  );
  const one = addLine(empty, { item: ARRACHERA, weightKg: '3.5' }, ana(1));
  return computeOrder(addLine(one, { item: GRINGA }, ana(2)));
}

describe('the price per kilo on the bill on screen (TM-2102)', () => {
  it('is under the weighed dish, and a counted dish has none', () => {
    const rows = billView(weighed(), undefined, []).rows;
    const arrachera = rows.find((row) => row.menuItemId === ARRACHERA.id);
    expect(arrachera?.gross).toBe(168000);
    expect(arrachera?.perKilo).toBe('$480.00');
    expect(rows.find((row) => row.menuItemId === GRINGA.id)?.perKilo).toBeNull();
  });
});
