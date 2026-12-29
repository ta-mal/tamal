import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id } from '../../../local/fixtures.testing';
import { S } from '../../../strings';
import { lineOf, openOrderOf } from '../floor/orders.testing';
import { joinWay, otherBlockText } from './mergeRules';

const T = S.pos.transferSheet;
const DISH = lineOf(1, 'Taco', 4000);

/** The order with one payment of $100.00; `reversed` when it was taken back. */
function paid(order: Order, reversed = false): Order {
  return {
    ...order,
    payments: [{ id: id(901), amount: 10000, reversal: reversed ? { at: 'x' } : null }],
  } as unknown as Order;
}

describe('which bill goes into which (#1996)', () => {
  const four = openOrderOf(4, { lines: [DISH] });
  const five = openOrderOf(5, { lines: [DISH] });

  it('joins the open bill into the other one, as before, when it has no payment', () => {
    const way = joinWay(four, five);
    expect(way.source.id).toBe(four.id);
    expect(way.target.id).toBe(five.id);
  });

  it('keeps the bill with a payment: the other one joins into it, so no payment moves', () => {
    const way = joinWay(paid(four), five);
    expect(way.source.id).toBe(five.id);
    expect(way.target.id).toBe(four.id);
  });

  it('a payment taken back moves no money: the open bill still joins into the other (#1301)', () => {
    const way = joinWay(paid(four, true), five);
    expect(way.source.id).toBe(four.id);
  });

  it('says on the other bill why it cannot come in: it has a payment too, or a whole-bill discount', () => {
    expect(otherBlockText(paid(four), five)).toBeNull();
    expect(otherBlockText(paid(four), paid(five))).toBe(T.otherPaid);
    const discounted = { ...five, discount: { kind: 'percent', value: '10' } } as unknown as Order;
    expect(otherBlockText(paid(four), discounted)).toBe(T.otherDiscounted);
    // An open bill with no payment goes into the other: the other's payment is no reason.
    expect(otherBlockText(four, paid(five))).toBeNull();
  });
});
