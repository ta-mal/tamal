import type { CashMovement, Order, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { owedByDrawer, pays, tipsOwedOfPayments, tipsPaidOf, waiterTipsOf } from './tipPayout';

/**
 * #1632 (proposed, recommended default "como-tarjeta", waiter loop r16): a cash tip taken into a
 * drawer on a waiter's table is owed to that waiter like her card tips: the same payout pays it,
 * only to her (#1591, #1602's verified hand-overs). A cash tip she collected at the table, or rang
 * into a drawer herself, is in her hand. The server's `tamal_pos_core.tip_payout.owed_by_drawer`.
 */

const PEDRO = id(11);
const ANA = id(12);
const MARISOL = id(13);
const T1 = '2026-12-13T19:00:00Z';

function cashAtDrawer(n: number, tip: number, by = MARISOL, more: Partial<Payment> = {}): Payment {
  return {
    id: id(8000 + n),
    check_id: id(6000 + n),
    shift_id: id(700),
    method: 'cash',
    amount: 57900,
    tip,
    at_table: false,
    created_at: T1,
    created_by: by,
    device_id: id(900),
    ...more,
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
    table_id: id(400),
    payments: pays,
    events: [],
    ...more,
  } as unknown as Order;
}

function payout(n: number, to: string, covers: string[], at = '2026-12-13T19:10:00Z') {
  return {
    id: id(9700 + n),
    shift_id: id(700),
    kind: 'tip_payout',
    amount: 5790,
    reason_code: 'waiter_card_tips',
    from_staff_id: to,
    covers_payment_ids: covers,
    created_at: at,
    created_by: MARISOL,
    device_id: id(901),
  } as unknown as CashMovement;
}

const tipsOf = (orders: Order[], movements: CashMovement[] = [], staffId = PEDRO) =>
  waiterTipsOf({ orders, movements, staffId, locationId: LOCATION_ID, today: '2026-12-13' });

describe('a cash tip taken at the drawer (#1632)', () => {
  it('is owed to the waiter of the table, and a payout to her pays it', () => {
    const pay = cashAtDrawer(1, 5790);
    const doc = order(1, [pay]);
    expect(owedByDrawer(pay, doc)).toBe(true);
    const toPedro = payout(1, PEDRO, [pay.id]);
    expect(pays(toPedro, pay.id, new Map([[pay.id, doc]]))).toBe(true);
    expect(tipsPaidOf([toPedro], undefined, [doc])).toEqual(new Map([[pay.id, toPedro.id]]));
  });

  it('is owed by nobody when she collected it at the table or rang it in herself', () => {
    const atTable = cashAtDrawer(2, 6000, PEDRO, { at_table: true });
    const rung = cashAtDrawer(3, 800, PEDRO);
    for (const pay of [atTable, rung]) {
      const doc = order(2, [pay]);
      expect(owedByDrawer(pay, doc)).toBe(false);
      expect(tipsPaidOf([payout(2, PEDRO, [pay.id])], undefined, [doc]).size).toBe(0);
    }
    expect(owedByDrawer(cashAtDrawer(4, 0), order(4, []))).toBe(false);
  });

  it('is owed by nobody on a counter sale with no table; a card tip there still is', () => {
    const pay = cashAtDrawer(13, 900);
    const counter = order(13, [pay], { table_id: null });
    expect(owedByDrawer(pay, counter)).toBe(false);
    expect(tipsOf([counter]).drawerCashOwedTotal).toBe(0);
    expect(tipsOwedOfPayments([pay], [counter], [])).toBe(0);
    const card = { ...pay, method: 'card' } as Payment;
    expect(owedByDrawer(card, order(13, [card], { table_id: null }))).toBe(true);
  });

  it('cannot be collected by another waiter', () => {
    const pay = cashAtDrawer(5, 5790);
    const doc = order(5, [pay]);
    expect(tipsPaidOf([payout(3, ANA, [pay.id])], undefined, [doc]).size).toBe(0);
    expect(tipsOf([doc], [payout(3, ANA, [pay.id])]).drawerCashOwedTotal).toBe(5790);
  });

  it('stays the waiter’s through an unverified hand-over', () => {
    const pay = cashAtDrawer(6, 5790, MARISOL, { created_at: '2026-12-13T19:05:00Z' });
    const forged = {
      id: id(4400),
      kind: 'waiter_changed',
      at: '2026-12-13T19:01:00Z',
      by: ANA,
      device_id: id(902),
      data: { from: PEDRO, to: ANA },
      unproven: true,
    };
    const doc = order(6, [pay], { assigned_to: ANA, events: [forged] } as Partial<Order>);
    expect(tipsOf([doc], [], ANA).drawerCashOwedTotal).toBe(0);
    expect(tipsOf([doc]).drawerCashOwedTotal).toBe(5790);
    expect(tipsPaidOf([payout(4, ANA, [pay.id])], undefined, [doc]).size).toBe(0);
  });

  it('shows on her Mi turno as owed, then paid; her card tips stay apart', () => {
    const pay = cashAtDrawer(7, 5790);
    const card = { ...cashAtDrawer(8, 3683), method: 'card' } as Payment;
    const docs = [order(7, [pay]), order(8, [card])];
    const before = tipsOf(docs);
    expect(before.drawerCashOwed).toEqual([{ id: pay.id, tip: 5790 }]);
    expect([before.drawerCashOwedTotal, before.drawerCashPaid]).toEqual([5790, 0]);
    expect(before.cardOwedTotal).toBe(3683);
    expect(before.cashKept).toBe(0);
    const after = tipsOf(docs, [payout(5, PEDRO, [pay.id])]);
    expect([after.drawerCashOwedTotal, after.drawerCashPaid]).toEqual([0, 5790]);
    expect(after.cardOwedTotal).toBe(3683);
  });

  it('leaves nothing owed once reversed, and a card-to-cash reset owes the cash tip once', () => {
    const back = { at: T1, by: MARISOL, reason_code: 'error' };
    const gone = cashAtDrawer(9, 5790, MARISOL, { reversal: back });
    expect(tipsOf([order(9, [gone])]).drawerCashOwedTotal).toBe(0);
    const card = {
      ...cashAtDrawer(10, 5790),
      method: 'card',
      reversal: { ...back, reason_code: 'undo_charge' },
    } as Payment;
    const reset = order(10, [card, cashAtDrawer(11, 5790)]);
    const tips = tipsOf([reset]);
    expect([tips.cardOwedTotal, tips.drawerCashOwedTotal]).toEqual([0, 5790]);
  });

  it('ends the same whatever order two drawers’ payouts arrive in', () => {
    const pay = cashAtDrawer(12, 5790);
    const doc = order(12, [pay]);
    const first = payout(6, PEDRO, [pay.id], '2026-12-13T19:10:00Z');
    const second = payout(7, PEDRO, [pay.id], '2026-12-13T19:12:00Z');
    const wrong = payout(8, ANA, [pay.id], '2026-12-13T19:08:00Z');
    const want = new Map([[pay.id, first.id]]);
    for (const moves of [
      [first, second, wrong],
      [wrong, second, first],
      [second, wrong, first],
    ]) {
      expect(tipsPaidOf(moves, undefined, [doc])).toEqual(want);
      expect(tipsOwedOfPayments([pay], [doc], moves)).toBe(0);
    }
    expect(tipsOwedOfPayments([pay], [doc], [wrong])).toBe(5790);
  });
});
