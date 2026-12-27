import type { CashMovement, Order, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { tipsPaidOf, waiterAt, waiterTipsOf } from './tipPayout';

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
    opened_by: PEDRO,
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

  it.each(['permission_missing', 'identity_unverified', 'unknown_staff'] as const)(
    'a payout the server holds %s pays no tip (security review)',
    (flag) => {
      const forged = { ...payout(4, [id(8001)], T1), flags: [flag] } as CashMovement;
      const real = payout(5, [id(8001)], '2026-12-13T19:05:00Z');
      expect(tipsPaidOf([forged]).size).toBe(0);
      expect(tipsPaidOf([real, forged])).toEqual(new Map([[id(8001), real.id]]));
    },
  );

  it('given a waiter, only payouts to her pay her tips (security review)', () => {
    const toAna = { ...payout(6, [id(8001)], T1), from_staff_id: ANA } as CashMovement;
    expect(tipsPaidOf([toAna], PEDRO).size).toBe(0);
    expect(tipsPaidOf([toAna], ANA).size).toBe(1);
  });
});

describe('a payout pays only the waiter who earned the tip (#1591)', () => {
  // the server's `test_tip_payout_checks_1591.py`, on the same story
  const card = order(20, [payment(20, 'card', 10000, 3683)]);
  const toAna = { ...payout(20, [id(8020)], T1), from_staff_id: ANA } as CashMovement;
  const honest = payout(21, [id(8020)], '2026-12-13T19:05:00Z');
  const handOver = (at: string) => ({
    id: id(4020),
    kind: 'waiter_changed',
    at,
    by: PEDRO,
    device_id: id(902),
    data: { from: PEDRO, to: ANA },
  });

  it('a payout to someone else leaves her tip owed; the honest one pays it', () => {
    expect(tipsPaidOf([toAna], undefined, [card]).size).toBe(0);
    expect(tipsPaidOf([toAna], ANA, [card]).size).toBe(0);
    expect(tipsPaidOf([toAna, honest], undefined, [card])).toEqual(
      new Map([[id(8020), honest.id]]),
    );
    expect(tipsOf([card], [toAna])).toMatchObject({ cardOwedTotal: 3683, cardPaid: 0 });
    expect(tipsOf([card], [toAna, honest])).toMatchObject({ cardOwedTotal: 0, cardPaid: 3683 });
  });

  it('a reassign with no hand-over never takes her tip (security review)', () => {
    const moved: Order = { ...card, assigned_to: ANA };
    expect(waiterAt(moved, Date.parse(T1))).toBe(PEDRO);
    expect(tipsPaidOf([toAna], undefined, [moved]).size).toBe(0);
    expect(tipsOf([moved], [toAna])).toMatchObject({ cardOwedTotal: 3683, cardPaid: 0 });
    const handed = {
      ...card,
      assigned_to: id(13),
      events: [handOver('2026-12-13T18:30:00Z')],
    } as unknown as Order;
    expect(waiterAt(handed, Date.parse(T1))).toBe(ANA);
  });

  it('a reassign back to an earlier holder never takes her tip (security review)', () => {
    const move = (n: number, at: string, from: string, to: string) => ({
      id: id(4100 + n),
      kind: 'waiter_changed',
      at,
      by: from,
      device_id: id(902),
      data: { from, to },
    });
    // Ana opened the table and handed it to Pedro before his card payment; set back to Ana
    const back = {
      ...card,
      opened_by: ANA,
      assigned_to: ANA,
      events: [move(1, '2026-12-13T18:30:00Z', ANA, PEDRO)],
    } as unknown as Order;
    expect(waiterAt(back, Date.parse(T1))).toBe(PEDRO);
    // Pedro to Ana and back, then set to Ana again
    const again = {
      ...card,
      assigned_to: ANA,
      events: [
        move(2, '2026-12-13T18:30:00Z', PEDRO, ANA),
        move(3, '2026-12-13T18:40:00Z', ANA, PEDRO),
      ],
    } as unknown as Order;
    expect(waiterAt(again, Date.parse(T1))).toBe(PEDRO);
    // set to Ana with no hand-over, then Ana hands it on with her PIN: before the first
    // hand-over the table was who opened it
    const on = {
      ...card,
      assigned_to: id(13),
      events: [move(6, '2026-12-13T19:30:00Z', ANA, id(13))],
    } as unknown as Order;
    expect(waiterAt(on, Date.parse(T1))).toBe(PEDRO);
    // Pedro to Ana to id(13), clocks reversed (#1275), then set to Ana with no hand-over
    const middle = {
      ...card,
      assigned_to: ANA,
      events: [
        move(7, '2026-12-13T19:30:00Z', PEDRO, ANA),
        move(8, '2026-12-13T19:29:00Z', ANA, id(13)),
      ],
    } as unknown as Order;
    expect(waiterAt(middle, Date.parse('2026-12-13T20:00:00Z'))).toBe(id(13));
    // the cost (#1602): Pedro to Ana on a fast tablet; Ana is paid, then hands to id(13), both
    // before it by clock: no hand-over takes effect before the one that gave its `from` the table
    // (#1602), so Pedro's
    const between = {
      ...card,
      assigned_to: id(13),
      events: [
        move(10, '2026-12-13T19:30:00Z', PEDRO, ANA),
        move(11, '2026-12-13T19:20:00Z', ANA, id(13)),
      ],
    } as unknown as Order;
    expect(waiterAt(between, Date.parse('2026-12-13T19:10:00Z'))).toBe(PEDRO);
    // set to Ana with no hand-over, paid, then Ana to Pedro and Pedro to Ana: still Pedro's
    const backAndForth = {
      ...card,
      assigned_to: ANA,
      events: [
        move(15, '2026-12-13T19:30:00Z', ANA, PEDRO),
        move(16, '2026-12-13T19:31:00Z', PEDRO, ANA),
      ],
    } as unknown as Order;
    expect(waiterAt(backAndForth, Date.parse(T1))).toBe(PEDRO);
    // set to Ana with no hand-over, then Ana to id(13) and back: no hand-over leads to Ana from
    // Pedro, so Pedro's earlier tip stays his
    const roundTrip = {
      ...card,
      assigned_to: ANA,
      events: [
        move(13, '2026-12-13T19:30:00Z', ANA, id(13)),
        move(14, '2026-12-13T19:31:00Z', id(13), ANA),
      ],
    } as unknown as Order;
    expect(waiterAt(roundTrip, Date.parse(T1))).toBe(PEDRO);
    // silent reassign to Ana, the app's hand-over from her to id(13), then silent reassigns:
    // assigned_to alone moves nothing
    const broken = (to: string) =>
      ({
        ...card,
        assigned_to: to,
        events: [move(12, '2026-12-13T19:20:00Z', ANA, id(13))],
      }) as unknown as Order;
    const after = Date.parse('2026-12-13T20:00:00Z');
    expect(waiterAt(broken(PEDRO), after)).toBe(waiterAt(broken(id(13)), after));
    // #1275: two quick hand-overs whose clocks came out reversed end with the last holder
    const quick = {
      ...card,
      assigned_to: id(13),
      events: [
        move(4, '2026-12-13T19:30:00Z', PEDRO, ANA),
        move(5, '2026-12-13T19:29:00Z', ANA, id(13)),
      ],
    } as unknown as Order;
    expect(waiterAt(quick, Date.parse('2026-12-13T20:00:00Z'))).toBe(id(13));
  });

  it('the tip is the waiter who held the table when it was paid', () => {
    const later = {
      ...card,
      assigned_to: ANA,
      events: [handOver('2026-12-13T19:30:00Z')],
    } as unknown as Order;
    expect(waiterAt(later, Date.parse(T1))).toBe(PEDRO);
    expect(tipsPaidOf([toAna], undefined, [later]).size).toBe(0);
    expect(tipsPaidOf([honest], undefined, [later]).size).toBe(1);
    const earlier = {
      ...card,
      assigned_to: ANA,
      events: [handOver('2026-12-13T18:00:00Z')],
    } as unknown as Order;
    expect(waiterAt(earlier, Date.parse(T1))).toBe(ANA);
    expect(tipsPaidOf([honest], undefined, [earlier]).size).toBe(0);
  });

  it('a payout naming no card tip pays nothing', () => {
    const cash = order(21, [payment(22, 'cash', 13000, 6000)]);
    expect(tipsPaidOf([payout(22, [id(8022)], T1)], undefined, [cash]).size).toBe(0);
  });

  it('without the order a payout still reads as paying', () => {
    expect(tipsPaidOf([toAna]).size).toBe(1);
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
      // #1632: no cash tip was taken into a drawer on her tables
      drawerCashOwed: [],
      drawerCashOwedTotal: 0,
      drawerCashPaid: 0,
      // #1708: no transfer, voucher or "Otro" tip
      transferOwed: [],
      transferOwedTotal: 0,
      transferPaid: 0,
      otherOwed: [],
      otherOwedTotal: 0,
      otherPaid: 0,
      // #1592: no tip of hers was paid and then refunded
      paidReversed: [],
      paidReversedTotal: 0,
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
      order(7, [payment(7, 'card', 1000, 100)], { opened_by: ANA, assigned_to: ANA }),
    ];
    expect(tipsOf(others)).toMatchObject({ cardOwedTotal: 0, cardOwed: [] });
    expect(tipsOf(others, [], ANA)).toMatchObject({ cardOwedTotal: 100 });
  });

  it('a tip paid to Pedro is owed to Ana again when a late hand-over makes it hers (#1591)', () => {
    // skeptic review of #1576, round 2, then #1591 (proposed): the cashier paid Pedro P's tip; a
    // hand-over to Ana from before P arrives later, so Ana held the table when P was paid. A
    // payout pays only the waiter who earned the tip, so it is owed to Ana again (the price of a
    // cashier no longer hiding a waiter's tips by paying them to someone else).
    const handOver = {
      id: id(4001),
      kind: 'waiter_changed',
      at: '2026-12-13T18:00:00Z',
      by: PEDRO,
      device_id: id(902),
      data: { from: PEDRO, to: ANA },
    };
    const late = [
      order(10, [payment(10, 'card', 1000, 300)], {
        assigned_to: ANA,
        events: [handOver],
      } as unknown as Partial<Order>),
    ];
    const paidPedro = [payout(7, [id(8010)], '2026-12-13T19:10:00Z')];
    expect(tipsOf(late, [], ANA)).toMatchObject({ cardOwedTotal: 300 });
    expect(tipsOf(late, paidPedro, ANA)).toMatchObject({ cardOwedTotal: 300, cardPaid: 0 });
  });

  it('owes a card tip of an earlier day charged into a shift still open (skeptic review)', () => {
    const late = [
      order(8, [payment(8, 'card', 1000, 250)], { business_date: '2026-12-12' }),
      order(9, [{ ...payment(9, 'card', 1000, 75), shift_id: id(701) }], {
        business_date: '2026-12-12',
      }),
    ];
    const got = waiterTipsOf({
      orders: late,
      movements: [],
      staffId: PEDRO,
      locationId: LOCATION_ID,
      today: '2026-12-13',
      openShifts: new Set([id(700)]),
    });
    // the one of the open shift; the one of a closed shift stays out
    expect(got).toMatchObject({ cardOwed: [{ id: id(8008), tip: 250 }], cardOwedTotal: 250 });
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
