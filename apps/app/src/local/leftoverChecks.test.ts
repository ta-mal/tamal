import { describe, expect, it } from 'vitest';
import type { Check, Order } from '@tamal/api-client';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder } from './orderDocs';
import { leftoverChecks } from './leftoverChecks';
import { addPayment } from './paymentDocs';
import { splitEqual } from './splitDocs';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);

/** A taco ($25.00) and a gringa ($65.00), split in two, and the second part paid in full. */
function twoPartsSecondPaid(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0003', table: { id: id(403), label: '3' } },
    ana(),
  );
  const split = splitEqual(
    addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2)),
    2,
    ana(3),
  );
  const second = split.checks.find((check) => check.seq === 2);
  if (second === undefined) throw new Error('no second check');
  return addPayment(
    split,
    {
      checkId: second.id,
      method: 'cash',
      amount: second.totals.due,
      tip: 0,
      tendered: second.totals.due,
    },
    ana(4),
    SHIFT,
  );
}

/** What the server stores when another tablet's later split dropped the second check. */
function secondDropped(order: Order): Order {
  const paid = Number(order.checks.find((check) => check.seq === 2)?.totals.paid);
  return withSecond(order, { in_split: false, totals: totalsOf(order, 0, paid, 0 - paid) });
}

function totalsOf(order: Order, total: number, paid: number, due: number): Check['totals'] {
  const second = order.checks.find((check) => check.seq === 2);
  if (second === undefined) throw new Error('no second check');
  return { ...second.totals, total, paid, due } as Check['totals'];
}

function withSecond(order: Order, patch: Partial<Check>): Order {
  return {
    ...order,
    checks: order.checks.map((check) => (check.seq === 2 ? { ...check, ...patch } : check)),
  };
}

describe('a check the last split dropped that still carries a payment (#838 item 3)', () => {
  it('is listed, so the payment is not hidden behind the checks of the split', () => {
    const order = secondDropped(twoPartsSecondPaid());
    const left = leftoverChecks(order);
    expect(left).toHaveLength(1);
    expect(left[0]?.totals.paid).toBe(4500);
  });

  it('is not listed while it is still part of the split', () => {
    expect(leftoverChecks(twoPartsSecondPaid())).toEqual([]);
  });

  it('is not listed once nothing points at it (no dishes, nothing paid)', () => {
    const order = twoPartsSecondPaid();
    const bare = withSecond(order, { in_split: false, totals: totalsOf(order, 0, 0, 0) });
    expect(leftoverChecks(bare)).toEqual([]);
  });

  it('adds up: what the split checks show plus what the leftover holds is what the order says', () => {
    const order = secondDropped(twoPartsSecondPaid());
    const shown = [
      ...order.checks.filter((check) => check.in_split !== false),
      ...leftoverChecks(order),
    ];
    expect(shown.reduce((sum, check) => sum + Number(check.totals.paid), 0)).toBe(
      Number(order.totals.paid),
    );
  });
});
