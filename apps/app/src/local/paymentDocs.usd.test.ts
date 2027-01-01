import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { addLine, type Actor, openOrder, PosError } from './orderDocs';
import { addPayment, type PaymentInput } from './paymentDocs';

/**
 * TM-2105 (proposed): a guest pays in US dollars. The payment is cash with `usd: {amount, rate}`,
 * its `tendered` the dollars' peso value (US cents x rate, rounded once, half up), the change in
 * pesos, so `amount + tip + change = tendered`.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

/** A check of $90.00. */
function orderOf90(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(401), label: '1' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

/** Pays the $90.00 check with `more` over US$10.00 at 17.25. */
function pay(more: Partial<PaymentInput>): Order {
  const order = orderOf90();
  const input: PaymentInput = {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: 9000,
    tip: 0,
    usd: { amount: 1000, rate: '17.25' },
    ...more,
  };
  return addPayment(order, input, ana(3), SHIFT);
}

function refusal(more: Partial<PaymentInput>): string {
  try {
    pay(more);
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'none';
}

describe('a payment in US dollars', () => {
  it('stores the dollars and the rate, tendered is their peso value, change in pesos', () => {
    const p = pay({}).payments?.at(-1);
    expect(p).toMatchObject({
      method: 'cash',
      amount: 9000,
      tendered: 17250,
      change: 8250,
      usd: { amount: 1000, rate: '17.25' },
    });
    expect((p?.amount ?? 0) + (p?.tip ?? 0) + (p?.change ?? 0)).toBe(p?.tendered);
  });

  it('works out tendered itself: a typed tendered is not trusted', () => {
    expect(pay({ tendered: 99999 }).payments?.at(-1)?.tendered).toBe(17250);
  });

  it('dollars worth less than the due pay that much: the check still owes the rest', () => {
    const paid = pay({ amount: 3450, usd: { amount: 200, rate: '17.25' } });
    expect(paid.payments?.at(-1)).toMatchObject({ amount: 3450, tendered: 3450, change: 0 });
    expect(paid.checks[0]?.totals.due).toBe(9000 - 3450);
  });

  it('refuses dollars that do not cover the amount and the tip', () => {
    expect(refusal({ usd: { amount: 100, rate: '17.25' } })).toBe('tendered_short');
  });

  it('refuses a rate the contract does not carry, part cents, and dollars on a card', () => {
    expect(refusal({ usd: { amount: 1000, rate: '0' } })).toBe('usd_invalid');
    expect(refusal({ usd: { amount: 1000, rate: '17.25001' } })).toBe('usd_invalid');
    expect(refusal({ usd: { amount: 10.5, rate: '17.25' } })).toBe('usd_invalid');
    expect(refusal({ method: 'card' })).toBe('usd_invalid');
  });

  it('a waiter at the table takes dollars as she takes cash (at_table)', () => {
    const p = pay({ atTable: true }).payments?.at(-1);
    expect(p).toMatchObject({ at_table: true, usd: { amount: 1000 } });
  });

  it('a peso payment has no usd', () => {
    const p = pay({ usd: undefined, tendered: 10000 }).payments?.at(-1);
    expect(p?.usd ?? null).toBeNull();
    expect(p?.change).toBe(1000);
  });
});
