import type { Order, Payment, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { deliveryAppTotals } from './corteApps';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { localShiftReport, shiftReportLines } from './shiftReport';

/**
 * #1888 (proposed, recommended default, waiter loop r64): what a delivery app pays is never cash
 * in the drawer, and the corte groups it under "Apps de reparto", one row per app, so the manager
 * checks the app's payout against it. Cash on the same kind of order is still cash.
 */
const SHIFT = id(700);
const BETO = id(300);

const shift = {
  id: SHIFT,
  location_id: LOCATION_ID,
  device_id: id(900),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: BETO,
  opening_float: centavos(50000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
} as Shift;

function pay(n: number, method: Payment['method'], amount: number, reference?: string): Payment {
  return {
    id: id(1000 + n),
    check_id: id(1),
    amount: centavos(amount),
    tip: centavos(0),
    method,
    shift_id: SHIFT,
    created_by: BETO,
    ...(reference === undefined ? {} : { reference }),
  } as Payment;
}

function order(n: number, name: string, payments: Payment[]): Order {
  const total = payments.reduce((sum, p) => sum + p.amount, 0);
  return {
    id: id(500 + n),
    status: 'closed',
    channel: 'counter',
    name,
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    device_id: id(900),
    closed_at: T0,
    lines: [],
    payments,
    totals: { total: centavos(total), tax: centavos(0), discount: centavos(0) },
  } as unknown as Order;
}

const input = (orders: Order[]) => ({
  shift,
  shifts: [shift],
  orders,
  movements: [],
  names: { [BETO]: 'Beto' },
  locationName: 'Centro',
});

const CONTEXT = {
  businessName: 'Taquería',
  location: { name: 'Centro', timezone: 'America/Mexico_City' },
  staff: { [BETO]: 'Beto' },
};

describe('delivery-app payments in the corte (#1888)', () => {
  const orders = [
    order(1, 'Rappi 4821', [pay(1, 'other', 17000, 'Rappi 4821')]),
    order(2, 'Rappi', [pay(2, 'other', 9000, 'Rappi')]),
    order(3, 'Uber Eats A7', [pay(3, 'other', 12000, 'Uber Eats A7')]),
    order(4, 'Ana', [pay(4, 'other', 5000, 'Vale 123')]),
    // An "Otro" typed by hand as "didi" is no app's (spelled unlike the chip).
    order(8, 'Didi', [pay(8, 'other', 1000, 'didi')]),
    // The guest of an app order paid cash at the counter after all: it is cash.
    order(5, 'DiDi Food 77', [pay(5, 'cash', 4000)]),
  ];

  it('groups the Otro payments of each app, apart from other Otro payments', () => {
    expect(deliveryAppTotals(input(orders))).toEqual([
      { app: 'Rappi', count: 2, amount: 26000 },
      { app: 'Uber Eats', count: 1, amount: 12000 },
    ]);
  });

  it('never counts an app payment as cash in the drawer; cash on an app order still is', () => {
    const report = localShiftReport(input(orders));
    // The $500.00 float plus the one cash payment: no app money.
    expect(report.expected_cash).toBe(54000);
    expect(report.by_method).toEqual([
      { method: 'cash', count: 1, amount: 4000, tips: 0 },
      { method: 'other', count: 5, amount: 44000, tips: 0 },
    ]);
  });

  it('leaves out a reversed app payment, as the money does', () => {
    const reversed = { ...pay(6, 'other', 8000, 'Rappi 9'), reversal: { at: T0, by: BETO } };
    const found = deliveryAppTotals(input([order(6, 'Rappi 9', [reversed as Payment])]));
    expect(found).toEqual([]);
  });

  it('prints "Apps de reparto" with one row per app under the methods', () => {
    const report = localShiftReport(input(orders));
    const text = shiftReportLines(
      report,
      { ...CONTEXT, deliveryApps: deliveryAppTotals(input(orders)) },
      T0,
    ).join('\n');
    expect(text).toMatch(/Apps de reparto/);
    expect(text).toMatch(/Rappi \(2\)\s+\$260\.00/);
    expect(text).toMatch(/Uber Eats \(1\)\s+\$120\.00/);
    expect(text).not.toMatch(/DiDi/);
  });

  it('prints nothing about apps when no app paid', () => {
    const plain = [order(7, 'Ana', [pay(7, 'cash', 3000)])];
    const text = shiftReportLines(
      localShiftReport(input(plain)),
      { ...CONTEXT, deliveryApps: deliveryAppTotals(input(plain)) },
      T0,
    ).join('\n');
    expect(text).not.toMatch(/Apps de reparto/);
  });
});
