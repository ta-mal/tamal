import { centavos, type DecimalString, type Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { givenOfDay } from './todayDiscounts';

/**
 * TM-2345 (proposed, recommended default; blind loop r176): what "Ventas de hoy" says about the
 * discounts and courtesies of the business day is worked out on the tablet from the bills it
 * holds, with the corte's own rules (`discountItems`, `courtesyItems`): the closed bills of
 * today's business day at this location, in whole centavos.
 */
const MARISOL = id(301);
const TODAY = '2026-12-13';

const by = { by: MARISOL, at: T0, authorized_by: null };

// the whole bill 10 % "promo" on a $175.00 dish: $17.50 off, shared out over its only line
const promo = {
  id: id(501),
  folio: 'A-0001',
  table_label: 'Mesa 1',
  status: 'closed',
  location_id: LOCATION_ID,
  business_date: TODAY,
  discount: { kind: 'percent', percent: '10' as DecimalString, reason_code: 'promo', ...by },
  totals: { discount: centavos(1750) },
  lines: [
    {
      id: id(601),
      name: 'Gringa',
      qty: '1' as DecimalString,
      amounts: { gross: centavos(17500), discount: centavos(1750) },
    },
  ],
} as unknown as Order;

// a courtesy on one dish, $85.00, with a reason and a note
const courtesy = {
  id: id(502),
  folio: 'A-0002',
  table_label: 'Mesa 2',
  status: 'closed',
  location_id: LOCATION_ID,
  business_date: TODAY,
  totals: { discount: centavos(8500) },
  lines: [
    {
      id: id(602),
      name: 'Gringa de pastor',
      qty: '1' as DecimalString,
      amounts: { gross: centavos(8500), discount: centavos(8500) },
      discount: {
        kind: 'courtesy',
        reason_code: 'queja',
        note: 'Llegó fría',
        ...by,
      },
    },
  ],
} as unknown as Order;

const names = { [MARISOL]: 'Marisol', [id(302)]: 'Ana' };
const day = (orders: Order[]) =>
  givenOfDay({ orders, locationId: LOCATION_ID, today: TODAY, names });

describe('the discounts and courtesies of the day on the tablet (TM-2345)', () => {
  it('lists the promo and the courtesy with the corte\u2019s totals, in whole centavos', () => {
    const given = day([promo, courtesy]);
    expect(given.discounts).toBe(10250);
    expect(given.courtesies).toBe(8500);
    expect(given.discount_items?.map((d) => [d.folio, d.amount, d.reason_code])).toEqual([
      ['A-0001', 1750, 'promo'],
    ]);
    expect(given.courtesy_items?.map((c) => [c.folio, c.amount, c.reason_code])).toEqual([
      ['A-0002', 8500, 'queja'],
    ]);
    expect(given.discount_reasons).toEqual([{ reason_code: 'promo', count: 1, amount: 1750 }]);
    expect(given.courtesy_reasons).toEqual([{ reason_code: 'queja', count: 1, amount: 8500 }]);
    expect(given.staff_names).toEqual({ [MARISOL]: 'Marisol' });
  });

  it('leaves out open bills, other days and other locations', () => {
    const open: Order = { ...promo, id: id(503), status: 'open' };
    const yesterday: Order = { ...promo, id: id(504), business_date: '2026-12-12' };
    const elsewhere: Order = { ...promo, id: id(505), location_id: id(999) };
    const given = day([open, yesterday, elsewhere]);
    expect(given.discounts).toBe(0);
    expect(given.discount_items).toEqual([]);
    expect(given.courtesy_items).toEqual([]);
  });

  it('counts a bill stamped on a fast tablet\u2019s later day as today\u2019s', () => {
    const fast: Order = { ...courtesy, id: id(506), business_date: '2026-12-14' };
    expect(day([fast]).courtesies).toBe(8500);
  });

  it('is empty on a day with nothing given', () => {
    const plain = { ...promo, id: id(507), discount: undefined, totals: { discount: 0 } } as never;
    const lines = [{ ...promo.lines?.[0], amounts: { gross: 17500, discount: 0 } }];
    const given = day([{ ...(plain as Order), lines } as unknown as Order]);
    expect(given.discounts).toBe(0);
    expect(given.discount_reasons).toEqual([]);
    expect(given.courtesy_reasons).toEqual([]);
  });
});
