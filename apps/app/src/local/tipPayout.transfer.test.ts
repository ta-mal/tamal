import type { CashMovement, Order, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { owedByDrawer, paidThenReversed, tipsOwedOfPayments, waiterTipsOf } from './tipPayout';

/**
 * #1708 (proposed, recommended default "spei-caja", waiter loop r27): a tip paid by transfer, by
 * voucher or by "Otro" is owed to the waiter like a card tip (#1576), whoever took the payment; a
 * QR tip not yet (TODO #871). Refunded after its payout, it stays paid (#1592). Mirror of
 * `packages/pos-core/tests/test_transfer_tips_1708.py`.
 */

const PEDRO = id(11);
const CARLA = id(13);
const PAID_AT = '2026-12-13T19:00:00Z';

function paid(n: number, method: string, tip: number, more: Partial<Payment> = {}): Payment {
  return {
    id: id(8200 + n),
    check_id: id(6200 + n),
    shift_id: id(700),
    method,
    amount: 15500,
    tip,
    reference: 'MBAN01002312270012345678',
    created_at: PAID_AT,
    created_by: PEDRO,
    device_id: id(900),
    ...more,
  } as Payment;
}

function order(n: number, pays: Payment[], more: Partial<Order> = {}): Order {
  return {
    id: id(5200 + n),
    folio: `A-00${20 + n}`,
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    status: 'closed',
    opened_by: PEDRO,
    assigned_to: PEDRO,
    table_id: id(400),
    payments: pays,
    events: [],
    ...more,
  } as unknown as Order;
}

function payout(n: number, covers: string[], amount: number, at = '2026-12-13T19:10:00Z') {
  return {
    id: id(9900 + n),
    shift_id: id(700),
    kind: 'tip_payout',
    amount,
    reason_code: 'waiter_card_tips',
    from_staff_id: PEDRO,
    covers_payment_ids: covers,
    created_at: at,
    created_by: CARLA,
    device_id: id(901),
  } as unknown as CashMovement;
}

const tipsOf = (orders: Order[], movements: CashMovement[] = []) =>
  waiterTipsOf({ orders, movements, staffId: PEDRO, locationId: LOCATION_ID, today: '2026-12-13' });

describe('a tip not paid in cash (#1708)', () => {
  it.each(['transfer', 'voucher', 'other'])('by %s is owed by the drawer like a card tip', (m) => {
    const pay = paid(1, m, 1550);
    expect(owedByDrawer(pay, order(1, [pay]))).toBe(true);
    // a counter sale's too, as a card tip
    expect(owedByDrawer(pay, order(1, [pay], { table_id: null }))).toBe(true);
    expect(owedByDrawer(paid(2, m, 0), order(2, [paid(2, m, 0)]))).toBe(false);
  });

  it('a QR tip is not, yet', () => {
    const pay = paid(1, 'qr', 1550);
    expect(owedByDrawer(pay, order(1, [pay]))).toBe(false);
  });

  it('Mi turno splits transfer from voucher and Otro, and a payout pays them', () => {
    const spei = paid(1, 'transfer', 1550);
    const second = paid(2, 'transfer', 3300, { created_at: '2026-12-13T19:01:00Z' });
    const vale = paid(3, 'other', 2000);
    const voucher = paid(4, 'voucher', 500);
    const orders = [order(1, [spei]), order(2, [second]), order(3, [vale]), order(4, [voucher])];
    const before = tipsOf(orders);
    // round 27: 15.50 + 33.00 of transfer tips, owed to Pedro
    expect(before.transferOwedTotal).toBe(4850);
    expect(before.transferOwed.map((p) => p.id)).toEqual([spei.id, second.id]);
    expect(before.otherOwedTotal).toBe(2500);
    expect(before.cardOwedTotal).toBe(0);
    const after = tipsOf(orders, [payout(1, [spei.id, second.id, vale.id], 6850)]);
    expect([after.transferOwedTotal, after.transferPaid]).toEqual([0, 4850]);
    expect([after.otherOwedTotal, after.otherPaid]).toEqual([500, 2000]);
    expect(tipsOwedOfPayments([spei, second, vale, voucher], orders, [])).toBe(7350);
  });

  it('refunded after its payout, stays paid and is listed as no longer earned (#1592)', () => {
    const pay = {
      ...paid(1, 'transfer', 1550),
      reversal: {
        at: '2026-12-13T19:20:00Z',
        by: CARLA,
        authorized_by: id(14),
        reason_code: 'charged_wrong',
      },
    } as Payment;
    const doc = order(1, [pay]);
    const toPedro = payout(1, [pay.id], 1550);
    expect(paidThenReversed([pay], [doc], [toPedro])).toMatchObject([
      { payment_id: pay.id, method: 'transfer', tip: 1550, staff_id: PEDRO },
    ]);
    const tips = tipsOf([doc], [toPedro]);
    expect([tips.transferOwedTotal, tips.transferPaid, tips.paidReversedTotal]).toEqual([
      0, 0, 1550,
    ]);
    expect(tipsOwedOfPayments([pay], [doc], [toPedro])).toBe(0);
  });
});
