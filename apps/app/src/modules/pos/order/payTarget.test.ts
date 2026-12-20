import { describe, expect, it } from 'vitest';
import type { Order } from '@tamal/api-client';
import { computeOrder } from '@tamal/money';
import { GRINGA, id, LOCATION_ID, PASTOR } from '../../../local/fixtures.testing';
import { chargeableDue } from '../../../local/leftoverChecks';
import { type Actor, addLine, openOrder } from '../../../local/orderDocs';
import { addPayment } from '../../../local/paymentDocs';
import { splitEqual } from '../../../local/splitDocs';
import { payTarget } from './payTarget';

const LOCATION = {
  id: LOCATION_ID,
  timezone: 'America/Mexico_City',
  business_day_cutoff: '04:00',
};
const T = Date.parse('2026-12-19T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

function whole(): Order {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0004', table: { id: id(404), label: '4' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

describe("payTarget: what the order screen's Cobrar charges (#1164)", () => {
  it('an order that is not split charges the whole due, with no part named', () => {
    const order = whole();
    expect(payTarget(order)).toEqual({ due: order.totals.due, part: null });
  });

  it('a split charges the first part that still owes, not the whole table', () => {
    const order = splitEqual(whole(), 3, ana(3));
    const target = payTarget(order);
    const first = order.checks.find((check) => check.seq === 1);
    expect(first).toBeDefined();
    expect(target.due).toBe(first?.totals.due);
    expect(target.due).toBeLessThan(order.totals.due);
    expect(target.part).toBe('Parte 1 de 3');
  });

  it('after part 1 is paid, Cobrar moves to part 2 and charges only its amount', () => {
    const split = splitEqual(whole(), 3, ana(3));
    const first = split.checks.find((check) => check.seq === 1);
    const second = split.checks.find((check) => check.seq === 2);
    if (first === undefined || second === undefined) throw new Error('missing checks');
    const paid = computeOrder(
      addPayment(
        split,
        {
          checkId: first.id,
          method: 'cash',
          amount: first.totals.due,
          tip: 0,
          tendered: first.totals.due,
        },
        ana(4),
        id(700),
      ),
    );
    expect(payTarget(paid)).toEqual({ due: second.totals.due, part: 'Parte 2 de 3' });
  });

  it('after another tablet drops a paid part, Cobrar charges the net due of the check left, not its raw due', () => {
    const split = splitEqual(whole(), 2, ana(3));
    const first = split.checks.find((check) => check.seq === 1);
    const second = split.checks.find((check) => check.seq === 2);
    if (first === undefined || second === undefined) throw new Error('missing checks');
    const paid = addPayment(
      split,
      {
        checkId: second.id,
        method: 'cash',
        amount: second.totals.due,
        tip: 0,
        tendered: second.totals.due,
      },
      ana(4),
      id(700),
    );
    const order = computeOrder({
      ...paid,
      split_mode: 'by_item',
      checks: paid.checks.map((check) => ({
        ...check,
        equal_part: null,
        ...(check.seq === 2 ? { in_split: false } : {}),
      })),
    });
    const target = payTarget(order);
    // What the pay sheet would charge now: the same list, the same first check.
    expect(target.due).toBe(chargeableDue(order, first.id));
    expect(target.part).toBe('Cuenta 1');
  });

  it("parts add up to the table: the amounts are the checks' own, none is divided here", () => {
    const order = splitEqual(whole(), 3, ana(3));
    const sum = order.checks.reduce((all, check) => all + check.totals.due, 0);
    expect(sum).toBe(order.totals.due);
  });
});
