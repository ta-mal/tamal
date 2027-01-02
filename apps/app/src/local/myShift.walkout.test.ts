import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, shiftOf, T0 } from './fixtures.testing';
import { myShiftOf } from './myShift';
import { salesByWaiter } from './waiterSales';

/**
 * #1994 (proposed, "fuga-gerente"): a bill a guest left without paying. Ana's sale is only what
 * was paid ($50.00 of $130.00); the unpaid $80.00 is nobody's sale and nothing is charged to her.
 */
const ANA = id(300);
const SHIFT = shiftOf(700);
const T1 = '2026-12-13T19:00:00Z';

function walkedOut(paid: number, walked = true): Order {
  const due = 13000 - paid;
  return {
    id: id(5001),
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    status: 'closed',
    folio: 'A-1',
    channel: 'dine_in',
    table_id: id(4001),
    table_label: '1',
    assigned_to: ANA,
    opened_by: ANA,
    opened_at: T0,
    device_id: SHIFT.device_id,
    closed_at: T1,
    reopen_count: 0,
    lines: [],
    checks: [],
    payments:
      paid > 0
        ? [
            {
              id: id(8001),
              check_id: id(6001),
              shift_id: SHIFT.id,
              method: 'cash',
              amount: paid,
              tip: 0,
              created_at: T1,
              created_by: ANA,
              device_id: SHIFT.device_id,
            },
          ]
        : [],
    events: walked
      ? [
          {
            id: id(7001),
            kind: 'walked_out',
            at: T1,
            by: ANA,
            authorized_by: id(301),
            device_id: SHIFT.device_id,
            data: { cycle: 0, amount: due },
          },
        ]
      : [],
    flags: [],
    totals: { gross: 13000, subtotal: 13000, discount: 0, tax: 0, total: 13000, tip: 0, paid, due },
  } as unknown as Order;
}

const mine = (orders: Order[]) =>
  myShiftOf({
    orders,
    shifts: [SHIFT],
    staffId: ANA,
    locationId: LOCATION_ID,
    today: '2026-12-13',
    pendingOrderIds: new Set(),
  });

describe('a walkout in Mi turno (#1994)', () => {
  it('her sale is what was paid, never the unpaid rest', () => {
    expect(salesByWaiter(walkedOut(5000)).get(ANA)).toBe(5000);
    expect(mine([walkedOut(5000)]).sales).toBe(5000);
  });

  it('a whole walkout is no sale of hers', () => {
    expect(salesByWaiter(walkedOut(0)).size).toBe(0);
    expect(mine([walkedOut(0)]).sales).toBe(0);
  });

  it('with no walkout the holder still gets the rest (unchanged)', () => {
    expect(salesByWaiter(walkedOut(5000, false)).get(ANA)).toBe(13000);
  });
});
