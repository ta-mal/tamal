// TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155): a percent off the whole bill
// for only its food ("Solo comida") or only its drinks ("Solo bebidas"), the twin of
// `tamal_contracts.money.in_scope`. The shared vectors cover the bill; these the helpers a sheet
// uses before it gives the discount.
import type { Centavos, DecimalString, Discount, Order, OrderLine } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { computeOrder, discountAmount, inScope, orderDiscountBase } from './money';

const AT = '2027-01-01T12:00:00Z';
const CHECK = '00000000-0000-0000-0000-000000000001';

function line(n: number, price: number, kind: OrderLine['kind']): OrderLine {
  return {
    id: `00000000-0000-0000-0000-00000000020${String(n)}`,
    menu_item_id: `00000000-0000-0000-0000-00000000030${String(n)}`,
    name: `Item ${String(n)}`,
    kind,
    qty: '1' as DecimalString,
    price: price as Centavos,
    tax_rate: '0.16' as DecimalString,
    check_id: CHECK,
    created_at: AT,
    created_by: CHECK,
    device_id: CHECK,
    amounts: {
      gross: 0 as Centavos,
      discount: 0 as Centavos,
      net: 0 as Centavos,
      tax: 0 as Centavos,
    },
  } as OrderLine;
}

function coupon(scope: Discount['scope'], cap?: number): Discount {
  return {
    kind: 'percent',
    percent: '20' as DecimalString,
    scope,
    ...(cap === undefined ? {} : { cap: cap as Centavos }),
    reason_code: 'promo',
    at: AT,
    by: CHECK,
  } as Discount;
}

const MESA5 = [line(1, 8500, 'dish'), line(2, 7500, 'dish'), line(3, 4500, 'drink')];

function bill(discount: Discount | null): Order {
  return {
    id: '00000000-0000-0000-0000-000000000901',
    checks: [{ id: CHECK, seq: 1, status: 'open' }],
    lines: MESA5,
    payments: [],
    discount,
  } as unknown as Order;
}

describe('a percent for one group of the bill (TM-2277)', () => {
  it('takes $32.00 off a $205.00 bill with $45.00 of drinks for 20 % of only the food', () => {
    const result = computeOrder(bill(coupon('food')));
    expect(result.totals.discount).toBe(3200);
    expect(result.totals.total).toBe(17300);
    expect((result.lines ?? []).map((x) => x.amounts.discount)).toEqual([1700, 1500, 0]);
  });

  it('works out what each group is worth before the discount is given', () => {
    const none = bill(null);
    expect(orderDiscountBase(none, 'food')).toBe(16000);
    expect(orderDiscountBase(none, 'drinks')).toBe(4500);
    expect(orderDiscountBase(none)).toBe(20500);
    expect(discountAmount(orderDiscountBase(none, 'food'), coupon('food'))).toBe(3200);
  });

  it('reads the group of the discount the bill already has', () => {
    expect(orderDiscountBase(bill(coupon('drinks')))).toBe(4500);
  });

  it('puts a line with no kind in neither group, and every line in no group', () => {
    const old = line(4, 2500, null);
    expect(inScope(old, 'food')).toBe(false);
    expect(inScope(old, 'drinks')).toBe(false);
    expect(inScope(old, null)).toBe(true);
    expect(inScope(line(5, 9900, 'combo'), 'food')).toBe(true);
    expect(inScope(line(6, 9900, 'other'), 'drinks')).toBe(false);
  });

  it('takes nothing when the group has no lines', () => {
    const dishes = { ...bill(coupon('drinks')), lines: MESA5.slice(0, 2) };
    expect(computeOrder(dishes).totals.discount).toBe(0);
  });

  it("refuses a group on a dish's own discount", () => {
    const dish = { ...line(1, 8500, 'dish'), discount: coupon('food') };
    expect(() => computeOrder({ ...bill(null), lines: [dish] })).toThrow(/no scope/);
  });

  it('refuses a group on anything but a percent', () => {
    const amount = {
      kind: 'amount',
      amount: 500,
      scope: 'food',
      reason_code: 'promo',
      at: AT,
      by: CHECK,
    };
    expect(() => computeOrder({ ...bill(null), discount: amount } as unknown as Order)).toThrow();
  });
});
