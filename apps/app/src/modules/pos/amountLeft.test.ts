import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../local/fixtures.testing';
import { type Actor, addLine, openOrder } from '../../local/orderDocs';
import { splitEqual } from '../../local/splitDocs';
import { amountLeft, amountShown } from './orders';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function twoDishes(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0001', table: { id: id(403), label: '3' } },
    ana(),
  );
  return computeOrder(addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2)));
}

/** Check 1 of an equal split in 2 is paid (its due paid, `extra` centavos above it). */
function firstPartPaid(extra = 0): Order {
  const split = splitEqual(twoDishes(), 2, ana(3));
  const first = split.checks.find((check) => check.seq === 1);
  if (first === undefined) throw new Error('no first check');
  const paid = first.totals.due + extra;
  return {
    ...split,
    totals: {
      ...split.totals,
      paid: paid,
      due: split.totals.total - paid,
    },
    checks: split.checks.map((check) =>
      check.id === first.id
        ? { ...check, status: 'paid', totals: { ...check.totals, paid, due: -extra } }
        : check,
    ),
  } as Order;
}

describe('what a partly paid table still owes (#1220)', () => {
  it('says nothing for an order nobody has paid on', () => {
    const order = twoDishes();
    expect(amountLeft(order)).toBeNull();
    expect(amountShown(order)).toEqual({ total: order.totals.total, left: null });
    const split = splitEqual(order, 2, ana(3));
    expect(amountLeft(split)).toBeNull();
  });

  it('after one part of an equal split is paid, it is what the other part owes, not the whole total', () => {
    const order = firstPartPaid();
    const second = order.checks.find((check) => check.seq === 2);
    if (second === undefined) throw new Error('no second check');
    expect(amountLeft(order)).toBe(second.totals.due);
    expect(amountLeft(order)).toBeLessThan(order.totals.total);
    expect(amountShown(order)).toEqual({ total: order.totals.total, left: second.totals.due });
  });

  it('takes the credit of an over-paid check off, the way Cobrar does', () => {
    const order = firstPartPaid(500);
    const second = order.checks.find((check) => check.seq === 2);
    if (second === undefined) throw new Error('no second check');
    expect(amountLeft(order)).toBe(second.totals.due - 500);
  });

  it('is the order due when the order has no checks, and says nothing once it is all paid', () => {
    const paid = { ...twoDishes(), checks: [] } as Order;
    const partly = {
      ...paid,
      totals: { ...paid.totals, paid: 1000, due: paid.totals.total - 1000 },
    } as Order;
    expect(amountLeft(partly)).toBe(paid.totals.total - 1000);
    const all = {
      ...paid,
      totals: { ...paid.totals, paid: paid.totals.total, due: 0 },
    } as Order;
    expect(amountLeft(all)).toBeNull();
  });
});
