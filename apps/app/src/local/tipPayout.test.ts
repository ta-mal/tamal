import type { CashMovement, Order, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { tipsPaidOf, waiterTipsOf } from './tipPayout';

/**
 * #1576 (proposed, recommended default "propina-tuya"): a waiter keeps her cash tips; the cashier
 * pays her card tips at "Recibir" with a `tip_payout` naming the card payments. A tip is paid by
 * the earliest payout that names it, so every device agrees in any order of arrival (the server's
 * `tamal_pos_core.tip_payout`).
 */

const PEDRO = id(11);
const ANA = id(12);
const T1 = '2026-12-13T19:00:00Z';

function payment(n: number, method: Payment['method'], amount: number, tip: number): Payment {
  return {
    id: id(8000 + n),
    check_id: id(6000 + n),
    shift_id: id(700),
    method,
    amount,
    tip,
    ...(method === 'cash' ? { at_table: true } : {}),
    created_at: T1,
    created_by: PEDRO,
    device_id: id(900),
  } as Payment;
}

function order(n: number, pays: Payment[], more: Partial<Order> = {}): Order {
  return {
    id: id(5000 + n),
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    status: 'closed',
    assigned_to: PEDRO,
    payments: pays,
    events: [],
    ...more,
  } as unknown as Order;
}

function payout(n: number, covers: string[], at: string): CashMovement {
  return {
    id: id(9700 + n),
    shift_id: id(700),
    kind: 'tip_payout',
    amount: 100,
    reason_code: 'waiter_card_tips',
    from_staff_id: PEDRO,
    covers_payment_ids: covers,
    created_at: at,
    created_by: ANA,
    device_id: id(901),
  } as unknown as CashMovement;
}

const tipsOf = (orders: Order[], movements: CashMovement[] = [], staffId = PEDRO) =>
  waiterTipsOf({ orders, movements, staffId, locationId: LOCATION_ID, today: '2026-12-13' });

describe('tipsPaidOf (#1576)', () => {
  it('keeps the earliest payout of each tip, in any order', () => {
    const early = payout(1, [id(8001), id(8002)], '2026-12-13T19:00:00Z');
    const late = payout(2, [id(8002)], '2026-12-13T19:05:00Z');
    const want = new Map([
      [id(8001), early.id],
      [id(8002), early.id],
    ]);
    expect(tipsPaidOf([early, late])).toEqual(want);
    expect(tipsPaidOf([late, early])).toEqual(want);
  });

  it('reads only payouts: a receipt of her cash names payments too', () => {
    const receipt = { ...payout(3, [id(8001)], T1), kind: 'cash_in' } as CashMovement;
    expect(tipsPaidOf([receipt]).size).toBe(0);
  });
});

describe('waiterTipsOf (#1576)', () => {
  const day = [
    order(1, [payment(1, 'cash', 13000, 6000)]),
    order(2, [payment(2, 'card', 10000, 3683)]),
    order(3, [payment(3, 'card', 5000, 500)]),
  ];

  it('splits her day: cash tips in her hand, card tips owed, oldest first', () => {
    expect(tipsOf(day)).toEqual({
      cashKept: 6000,
      cardOwed: [
        { id: id(8002), tip: 3683 },
        { id: id(8003), tip: 500 },
      ],
      cardOwedTotal: 4183,
      cardPaid: 0,
    });
  });

  it('a tip a payout named is paid, the rest still owed', () => {
    const got = tipsOf(day, [payout(1, [id(8002)], T1)]);
    expect(got).toMatchObject({ cardOwedTotal: 500, cardPaid: 3683 });
  });

  it('leaves out a reversed card payment, another day, another location and another waiter', () => {
    const back = { at: T1, by: ANA, reason_code: 'charged_wrong', device_id: id(901) };
    const others = [
      order(4, [{ ...payment(4, 'card', 1000, 100), reversal: back }]),
      order(5, [payment(5, 'card', 1000, 100)], { business_date: '2026-12-12' }),
      order(6, [payment(6, 'card', 1000, 100)], { location_id: id(999) }),
      order(7, [payment(7, 'card', 1000, 100)], { assigned_to: ANA }),
    ];
    expect(tipsOf(others)).toMatchObject({ cardOwedTotal: 0, cardOwed: [] });
    expect(tipsOf(others, [], ANA)).toMatchObject({ cardOwedTotal: 100 });
  });

  it('nothing counts when the device knows no business day', () => {
    const none = waiterTipsOf({
      orders: day,
      movements: [],
      staffId: PEDRO,
      locationId: LOCATION_ID,
      today: null,
    });
    expect(none).toMatchObject({ cashKept: 0, cardOwedTotal: 0 });
  });
});
