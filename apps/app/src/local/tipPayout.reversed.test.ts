import type { CashMovement, Order, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { paidThenReversed, tipPaidOutOf, tipsOwedOfPayments, waiterTipsOf } from './tipPayout';

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): a payment refunded or reversed after
 * (or before) a payout paid its tip to the waiter. The tip stays paid: owed by nobody again, no
 * payout undone. It is listed as paid but no longer earned, for the manager on Caja and the corte
 * and for the waiter on Mi turno. Read from the documents, so any order of arrival ends the same.
 * Mirror of `packages/pos-core/tests/test_tip_paid_reversed_1592.py`.
 */

const PEDRO = id(11);
const ANA = id(12);
const CARLA = id(13);
const PAID_AT = '2026-12-13T19:00:00Z';

function card(n: number, tip: number, more: Partial<Payment> = {}): Payment {
  return {
    id: id(8100 + n),
    check_id: id(6100 + n),
    shift_id: id(700),
    method: 'card',
    amount: 10000,
    tip,
    created_at: PAID_AT,
    created_by: PEDRO,
    device_id: id(900),
    ...more,
  } as Payment;
}

function order(n: number, pays: Payment[]): Order {
  return {
    id: id(5100 + n),
    folio: `A-00${10 + n}`,
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    status: 'closed',
    opened_by: PEDRO,
    assigned_to: PEDRO,
    table_id: id(400),
    payments: pays,
    events: [],
  } as unknown as Order;
}

function payout(n: number, to: string, covers: string[], at = '2026-12-13T19:10:00Z') {
  return {
    id: id(9800 + n),
    shift_id: id(700),
    kind: 'tip_payout',
    amount: 3683,
    reason_code: 'waiter_card_tips',
    from_staff_id: to,
    covers_payment_ids: covers,
    created_at: at,
    created_by: CARLA,
    device_id: id(901),
  } as unknown as CashMovement;
}

const refunded = (pay: Payment, at: string): Payment => ({
  ...pay,
  reversal: { at, by: CARLA, authorized_by: id(14), reason_code: 'charged_wrong' },
});

const tipsOf = (orders: Order[], movements: CashMovement[], staffId = PEDRO) =>
  waiterTipsOf({ orders, movements, staffId, locationId: LOCATION_ID, today: '2026-12-13' });

describe('a tip paid out and then refunded (#1592)', () => {
  it('stays paid, is owed by nobody, and is listed with the waiter and the payout', () => {
    const pay = refunded(card(1, 3683), '2026-12-13T19:20:00Z');
    const doc = order(1, [pay]);
    const toPedro = payout(1, PEDRO, [pay.id]);
    expect(paidThenReversed([pay], [doc], [toPedro])).toEqual([
      {
        order_id: doc.id,
        folio: 'A-0011',
        payment_id: pay.id,
        method: 'card',
        tip: 3683,
        staff_id: PEDRO,
        payout_id: toPedro.id,
        reversed_at: '2026-12-13T19:20:00Z',
      },
    ]);
    expect(tipsOwedOfPayments([pay], [doc], [toPedro])).toBe(0);
  });

  it('ends the same when the refund came before the payout, in any order of the payouts', () => {
    const early = refunded(card(2, 3683), '2026-12-13T19:05:00Z');
    const doc = order(2, [early]);
    const first = payout(2, PEDRO, [early.id]);
    const second = payout(3, PEDRO, [early.id], '2026-12-13T19:15:00Z');
    const a = paidThenReversed([early], [doc], [first, second]);
    const b = paidThenReversed([early], [doc], [second, first]);
    expect(a).toEqual(b);
    expect(a.map((r) => r.payout_id)).toEqual([first.id]);
  });

  it('lists nothing with no reversal, no payout, or a payout to another waiter', () => {
    const pay = card(4, 3683);
    expect(paidThenReversed([pay], [order(4, [pay])], [payout(4, PEDRO, [pay.id])])).toEqual([]);
    const gone = refunded(pay, '2026-12-13T19:20:00Z');
    expect(paidThenReversed([gone], [order(4, [gone])], [])).toEqual([]);
    expect(paidThenReversed([gone], [order(4, [gone])], [payout(5, ANA, [gone.id])])).toEqual([]);
  });

  it('tells "Revertir" whose tip a payout already paid, before the reversal', () => {
    const pay = card(8, 3683);
    const doc = order(8, [pay]);
    expect(tipPaidOutOf(doc, pay.id, [payout(8, PEDRO, [pay.id])])).toEqual({
      tip: 3683,
      staffId: PEDRO,
    });
    expect(tipPaidOutOf(doc, pay.id, [])).toBeNull();
    expect(tipPaidOutOf(doc, pay.id, [payout(9, ANA, [pay.id])])).toBeNull();
  });

  it('tells the waiter on Mi turno, and her paid and owed tips leave it out', () => {
    const kept = card(6, 1000);
    const gone = refunded(card(7, 3683), '2026-12-13T19:20:00Z');
    const orders = [order(6, [kept]), order(7, [gone])];
    const moves = [payout(6, PEDRO, [kept.id, gone.id])];
    const tips = tipsOf(orders, moves);
    expect(tips.paidReversed).toEqual([{ id: gone.id, tip: 3683, folio: 'A-0017' }]);
    expect(tips.paidReversedTotal).toBe(3683);
    expect(tips.cardPaid).toBe(1000);
    expect(tips.cardOwedTotal).toBe(0);
    // another waiter's Mi turno says nothing of it
    expect(tipsOf(orders, moves, ANA).paidReversed).toEqual([]);
  });

  it('adds a tip of an earlier day refunded today, and nothing else of other days (skeptic review round 2)', () => {
    const YESTERDAY = '2026-12-12';
    const before = (n: number, pays: Payment[], more: Partial<Order> = {}): Order => ({
      ...order(n, pays),
      business_date: YESTERDAY,
      ...more,
    });
    const today = refunded(card(10, 3683), '2026-12-13T15:00:00Z');
    const thatDay = refunded(card(11, 500), '2026-12-12T22:00:00Z');
    const elsewhere = refunded(card(12, 700), '2026-12-13T15:00:00Z');
    const anas = refunded(card(13, 900, { created_by: ANA }), '2026-12-13T15:00:00Z');
    const orders = [
      before(10, [today]),
      before(11, [thatDay]),
      before(12, [elsewhere], { location_id: id(999) }),
      before(13, [anas], { assigned_to: ANA, opened_by: ANA }),
    ];
    const moves = [
      payout(10, PEDRO, [today.id, thatDay.id, elsewhere.id], '2026-12-12T21:00:00Z'),
      payout(11, ANA, [anas.id], '2026-12-12T21:00:00Z'),
    ];
    const dayOf = (at: string) => at.slice(0, 10);
    const input = { orders, movements: moves, locationId: LOCATION_ID, today: '2026-12-13', dayOf };
    expect(waiterTipsOf({ ...input, staffId: PEDRO }).paidReversed).toEqual([
      { id: today.id, tip: 3683, folio: 'A-0020' },
    ]);
    expect(waiterTipsOf({ ...input, staffId: ANA }).paidReversed).toEqual([
      { id: anas.id, tip: 900, folio: 'A-0023' },
    ]);
    // without the day of an instant, only today's orders and open shifts count, as before
    expect(tipsOf(orders, moves).paidReversed).toEqual([]);
  });

  it('#1679: a card tip a dish refund gave back is no longer owed to her on Mi turno', () => {
    const pay = card(9, 750);
    const refund = {
      id: id(7900),
      kind: 'dish_refunded',
      at: '2026-12-13T19:30:00Z',
      by: CARLA,
      authorized_by: id(14),
      device_id: id(901),
      data: {
        payment_id: pay.id,
        shift_id: id(700),
        items: [{ line_id: id(3100), qty: '1' }],
        amount: 3000,
        tip: 750,
        cycle: 0,
      },
    };
    const kept = order(9, [pay]);
    const back = { ...kept, events: [refund] } as unknown as Order;
    expect(tipsOf([kept], []).cardOwedTotal).toBe(750);
    expect(tipsOf([back], []).cardOwedTotal).toBe(0);
    // security review round 1: a part of the tip is over and leaves her tip owed
    const part = {
      ...kept,
      events: [{ ...refund, data: { ...refund.data, tip: 1 } }],
    } as unknown as Order;
    expect(tipsOf([part], []).cardOwedTotal).toBe(750);
  });
});
