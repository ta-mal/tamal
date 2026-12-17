import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, closeIfPaid, isPaidInFull, openOrder } from './orderDocs';
import { leftoverChecks, payableChecks } from './leftoverChecks';
import { addPayment } from './paymentDocs';
import { isOverpaid } from './qrPay';
import { splitByItem, splitEqual } from './splitDocs';

/**
 * #1054: Cobrar after another tablet's split dropped a check that holds a payment. A taco is
 * $25.00 and a gringa $65.00; the table owes $90.00.
 */
const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

function table(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '3' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

function checkOf(order: Order, seq: number) {
  const found = order.checks.find((check) => check.seq === seq);
  if (found === undefined) throw new Error(`no check ${String(seq)}`);
  return found;
}

function pay(order: Order, seq: number, amount: number, offset: number): Order {
  return addPayment(
    order,
    { checkId: checkOf(order, seq).id, method: 'cash', amount, tip: 0, tendered: amount },
    ana(offset),
    SHIFT,
  );
}

/** By dish: the taco on check 1, the gringa on check 2, check 2 paid $65.00. */
function byDishSecondPaid(): Order {
  const base = table();
  const split = splitByItem(
    base,
    2,
    new Map((base.lines ?? []).map((line, index) => [line.id, index + 1])),
    ana(3),
  );
  return pay(split, 2, 6500, 4);
}

/** What the server stores after another tablet put everything back on one check. */
function backOnOneCheck(order: Order): Order {
  const first = checkOf(order, 1);
  return computeOrder({
    ...order,
    split_mode: 'none',
    lines: (order.lines ?? []).map((line) => ({ ...line, check_id: first.id })),
    checks: order.checks.map((check) => (check.seq === 2 ? { ...check, in_split: false } : check)),
  });
}

/** Equal in 3 ($30.00 each); check 3 paid; another tablet's split of 2 dropped check 2. */
function equalSecondDropped(): Order {
  const paid = pay(splitEqual(table(), 3, ana(3)), 3, 3000, 4);
  return computeOrder({
    ...paid,
    checks: paid.checks.map((check) => (check.seq === 2 ? { ...check, in_split: false } : check)),
  });
}

describe('by dish: a dropped check already holds $65.00 of the $90.00', () => {
  it('Cobrar offers $25.00 on check 1, not $90.00', () => {
    const order = backOnOneCheck(byDishSecondPaid());
    expect(checkOf(order, 1).totals.due).toBe(9000);
    expect(payableChecks(order).map((check) => [check.seq, check.totals.due])).toEqual([[1, 2500]]);
  });

  it('refuses a charge over $25.00 (no guest pays twice) and closes on exactly $25.00', () => {
    const order = backOnOneCheck(byDishSecondPaid());
    expect(() => pay(order, 1, 2501, 10)).toThrow(/over_due|more than/);
    const paid = pay(order, 1, 2500, 11);
    expect(paid.totals.due).toBe(0);
    expect(isPaidInFull(paid)).toBe(true);
    expect(closeIfPaid(paid, ana(12)).status).toBe('closed');
  });

  it('a part payment leaves the rest: $10.00 then $15.00', () => {
    const first = pay(backOnOneCheck(byDishSecondPaid()), 1, 1000, 10);
    expect(payableChecks(first).map((check) => check.totals.due)).toEqual([1500]);
    expect(isPaidInFull(first)).toBe(false);
    expect(closeIfPaid(pay(first, 1, 1500, 11), ana(12)).status).toBe('closed');
  });

  it('a table already charged twice is warned about, whichever check holds the money', () => {
    const one = backOnOneCheck(byDishSecondPaid());
    const first = (one.payments ?? [])[0];
    if (first === undefined) throw new Error('no payment');
    const doubled = computeOrder({
      ...one,
      payments: [
        ...(one.payments ?? []),
        {
          ...first,
          id: id(555),
          check_id: checkOf(one, 1).id,
          amount: 9000 as never,
          tendered: 9000 as never,
        },
      ],
    });
    // Built straight from the stored facts: the order pays $155.00 against $90.00.
    expect(doubled.totals.due).toBe(-6500);
    expect(isOverpaid(doubled)).toBe(true);
  });
});

describe('equal split: the dropped check still owes its $30.00 share', () => {
  it('Cobrar offers the dropped check as "Cuenta anterior" besides check 1', () => {
    const order = equalSecondDropped();
    expect(leftoverChecks(order).map((check) => check.seq)).toEqual([2]);
    expect(payableChecks(order).map((check) => [check.seq, check.totals.due])).toEqual([
      [1, 3000],
      [2, 3000],
    ]);
  });

  it('takes both and the table closes; more than the share is refused', () => {
    const order = equalSecondDropped();
    expect(() => pay(order, 2, 3001, 10)).toThrow(/over_due|more than/);
    const both = pay(pay(order, 2, 3000, 11), 1, 3000, 12);
    expect(both.totals.due).toBe(0);
    expect(closeIfPaid(both, ana(13)).status).toBe('closed');
  });

  it('a dropped check that owes nothing still cannot be charged', () => {
    const settled = pay(equalSecondDropped(), 2, 3000, 10);
    expect(() => pay(settled, 2, 100, 11)).toThrow(/check_not_found|not in the order/);
  });
});
