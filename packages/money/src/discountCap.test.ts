import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { computeOrder, discountAmount, heldAtCap, orderDiscountBase } from './index';
import { check, line, order, percentOff } from './testing/build';

/** TM-2111 (proposed): 50 % with a manager's PIN, capped at the $45.00 the sheet showed. */
const half = { ...percentOff('50'), cap: centavos(4500) };
const twoBeers = [line(1, 4500), line(2, 4500)];
const later = [line(3, 6500), line(4, 14500)];

describe('a whole-bill percent capped at what the manager allowed (TM-2111)', () => {
  it('stays at the cap when dishes are added', () => {
    const bill = computeOrder(order([...twoBeers, ...later], { discount: half }));
    expect(bill.totals.discount).toBe(4500);
    expect(bill.totals.total).toBe(25500);
  });

  it('a dish taken off lowers it under the cap', () => {
    const bill = computeOrder(
      order([line(1, 4500), line(2, 4500, '1', { void: true })], { discount: half }),
    );
    expect(bill.totals.discount).toBe(2250);
  });

  it('a new cap from a new PIN raises it', () => {
    const wider = { ...half, cap: centavos(15000) };
    expect(computeOrder(order([...twoBeers, ...later], { discount: wider })).totals.discount).toBe(
      15000,
    );
  });

  it('an equal split shares the capped amount', () => {
    const bill = computeOrder(
      order([...twoBeers, ...later], {
        discount: half,
        split: 'equal',
        checks: [check(1, [1, 2]), check(2, [2, 2])],
      }),
    );
    expect(bill.checks.reduce((total, c) => total + c.totals.discount, 0)).toBe(4500);
  });

  it('rounds the percent once, then caps', () => {
    const third = { ...percentOff('33.3333'), cap: centavos(1000) };
    expect(discountAmount(centavos(1001), third)).toBe(334);
    expect(discountAmount(centavos(9001), third)).toBe(1000);
  });

  it('refuses a cap on anything but a percent', () => {
    expect(() =>
      discountAmount(centavos(1000), {
        kind: 'amount',
        amount: centavos(500),
        cap: centavos(400),
        reason_code: 'promo',
        at: half.at,
        by: half.by,
      }),
    ).toThrow(/only a percent carries a cap/);
  });

  it('says when the cap holds the discount back, and by how much', () => {
    expect(heldAtCap(order(twoBeers, { discount: half }))).toBeNull();
    expect(heldAtCap(order([...twoBeers, ...later], { discount: half }))).toEqual({
      cap: 4500,
      uncapped: 15000,
    });
    expect(heldAtCap(order([...twoBeers, ...later], { discount: percentOff('50') }))).toBeNull();
  });

  it('the base is the dishes that count, each after its own discount', () => {
    const dishes = [
      line(1, 4500),
      line(2, 6500, '1', { discount: percentOff('10') }),
      line(3, 900, '1', { void: true }),
    ];
    expect(orderDiscountBase(order(dishes))).toBe(4500 + 5850);
  });
});
