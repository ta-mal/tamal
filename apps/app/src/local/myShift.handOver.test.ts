import { centavos, type Order, type Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, shiftOf, T0 } from './fixtures.testing';
import { myShiftOf } from './myShift';
import { localShiftReport } from './shiftReport';
import { waiterTipsOf } from './tipPayout';

/**
 * #1640 (proposed, recommended default "venta-por-cobro"): Mi turno credits each payment's sale
 * and tip to the waiter who held the table when it was taken, by the verified hand-overs the tip
 * payouts use (#1602); an unverified one moves nothing. A bill is one "cuenta cobrada" of whoever
 * held it when it closed. Round 17: Mesa 5 ($150), Ana charges $75 by card with a $7.50 tip,
 * hands it to Beto, Beto takes the other $75 in cash. Fixed clocks.
 */

const ANA = id(300);
const BETO = id(301);
const PEDRO = id(302);
const SHIFT = shiftOf(700);
const BASE = Date.parse('2026-12-13T19:00:00Z');
const at = (s: number) => new Date(BASE + s * 1000).toISOString();
const NAMES = new Map([
  [ANA, 'Ana'],
  [BETO, 'Beto'],
]);

function pay(n: number, s: number, amount: number, by: string, more: Partial<Payment> = {}) {
  return {
    id: id(8000 + n),
    check_id: id(6000),
    shift_id: SHIFT.id,
    method: 'cash',
    amount: centavos(amount),
    tip: centavos(0),
    created_at: at(s),
    created_by: by,
    device_id: SHIFT.device_id,
    ...more,
  } as Payment;
}

const move = (n: number, s: number, from: string, to: string, more: object = {}) => ({
  id: id(7000 + n),
  kind: 'waiter_changed',
  at: at(s),
  by: from,
  device_id: SHIFT.device_id,
  data: { from, to },
  ...more,
});

/** Mesa 5, opened by Ana; `assigned` is where the floor shows it now. */
function mesa5(payments: Payment[], events: object[], assigned: string, closed = true): Order {
  const paid = payments.reduce((sum, p) => sum + (p.reversal == null ? p.amount : 0), 0);
  const tip = payments.reduce((sum, p) => sum + (p.tip ?? 0), 0);
  const totals = { gross: 15000, subtotal: 15000, discount: 0, tax: 0, total: 15000, tip, paid };
  return {
    id: id(5005),
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    status: closed ? 'closed' : 'open',
    folio: 'A-5',
    channel: 'dine_in',
    table_id: id(4005),
    table_label: '5',
    assigned_to: assigned,
    opened_by: ANA,
    opened_at: T0,
    device_id: SHIFT.device_id,
    closed_at: closed ? at(31) : null,
    lines: [],
    checks: [
      {
        id: id(6000),
        seq: 1,
        in_split: true,
        status: paid >= 15000 ? 'paid' : 'open',
        totals: { ...totals, due: 15000 - paid },
      },
    ],
    payments,
    events,
    flags: [],
    totals: { ...totals, due: 15000 - paid },
  } as unknown as Order;
}

const mine = (orders: Order[], staffId: string) =>
  myShiftOf({
    orders,
    shifts: [SHIFT],
    staffId,
    locationId: LOCATION_ID,
    today: '2026-12-13',
    pendingOrderIds: new Set(),
    staffNames: NAMES,
    waitersCollect: true,
  });

const anaCard = pay(1, 10, 7500, ANA, { method: 'card', tip: centavos(750) });
const betoCash = pay(2, 30, 7500, BETO);
const round17 = mesa5([anaCard, betoCash], [move(1, 20, ANA, BETO)], BETO);

describe('Mi turno after a table hand-over (#1640)', () => {
  it('round 17: Ana gets her $75 and her $7.50 tip, Beto his $75; each says so', () => {
    const ana = mine([round17], ANA);
    const beto = mine([round17], BETO);
    expect([ana.sales, ana.tips, ana.cardTipsOwed]).toEqual([7500, 750, 750]);
    expect([beto.sales, beto.tips]).toEqual([7500, 0]);
    // the bill is Beto's "cuenta cobrada": he held it when it closed; both served the table
    expect([ana.billsPaid, beto.billsPaid]).toEqual([0, 1]);
    expect([ana.tablesServed, beto.tablesServed]).toEqual([1, 1]);
    expect(ana.handedBills).toEqual([
      expect.objectContaining({ orderId: round17.id, amount: 7500, gave: true, other: 'Beto' }),
    ]);
    expect(beto.handedBills).toEqual([
      expect.objectContaining({ orderId: round17.id, amount: 7500, gave: false, other: 'Ana' }),
    ]);
  });

  it('an unverified hand-over moves nothing: the sale and the bill stay with Ana', () => {
    // Pedro, a third waiter, handed it from his tablet: the server marked it `unproven`
    const forged = mesa5(
      [anaCard, betoCash],
      [move(1, 20, ANA, BETO, { by: PEDRO, unproven: true })],
      BETO,
    );
    const ana = mine([forged], ANA);
    const beto = mine([forged], BETO);
    expect([ana.sales, ana.billsPaid, ana.tips]).toEqual([15000, 1, 750]);
    expect([beto.sales, beto.billsPaid, beto.tips]).toEqual([0, 0, 0]);
    expect(ana.handedBills).toEqual([]);
  });

  it('a hand-over and then its undo: what Beto took in between is his, the rest Ana’s', () => {
    const back = [move(1, 20, ANA, BETO), move(2, 25, BETO, ANA, { by: ANA })];
    const none = mesa5([anaCard, pay(2, 30, 7500, ANA)], back, ANA);
    expect([mine([none], ANA).sales, mine([none], BETO).sales]).toEqual([15000, 0]);
    expect(mine([none], ANA).handedBills).toEqual([]);
    const his = mesa5(
      [pay(1, 22, 7500, BETO, { method: 'card' }), pay(2, 30, 7500, ANA)],
      back,
      ANA,
    );
    const ana = mine([his], ANA);
    expect([ana.sales, ana.billsPaid, mine([his], BETO).sales]).toEqual([7500, 1, 7500]);
    expect(ana.handedBills).toEqual([
      expect.objectContaining({ amount: 7500, gave: false, other: 'Beto' }),
    ]);
  });

  it('Mi turno, Caja and the corte agree to the centavo', () => {
    const ana = mine([round17], ANA);
    const beto = mine([round17], BETO);
    const report = localShiftReport({
      shift: SHIFT,
      shifts: [SHIFT],
      orders: [round17],
      movements: [],
      names: {},
      locationName: 'x',
    });
    expect(ana.sales + beto.sales).toBe(report.net_sales);
    expect(ana.tips + beto.tips).toBe(report.tips);
    expect(ana.billsPaid + beto.billsPaid).toBe(report.orders_closed);
    // Caja's "Recibir" pays the card tips by the same rule (`waiterTipsOf`)
    const caja = (staffId: string) =>
      waiterTipsOf({
        orders: [round17],
        movements: [],
        staffId,
        locationId: LOCATION_ID,
        today: '2026-12-13',
      }).cardOwedTotal;
    expect([caja(ANA), caja(BETO)]).toEqual([ana.cardTipsOwed, beto.cardTipsOwed]);
  });

  it('facts in any order of arrival end the same', () => {
    const shuffled = mesa5([betoCash, anaCard], [move(1, 20, ANA, BETO)], BETO);
    for (const staffId of [ANA, BETO]) {
      const a = mine([round17], staffId);
      const b = mine([shuffled], staffId);
      expect([b.sales, b.tips, b.billsPaid, b.handedBills]).toEqual([
        a.sales,
        a.tips,
        a.billsPaid,
        a.handedBills,
      ]);
    }
  });

  it('with no shift open, a sale she took on a bill Beto closed still shows her day (#1507)', () => {
    // Ana took $75 cash with no tip, handed the table over, Beto closed it; the cashier closed
    const cash = mesa5([pay(1, 10, 7500, ANA), betoCash], [move(1, 20, ANA, BETO)], BETO);
    const ana = myShiftOf({
      orders: [cash],
      shifts: [],
      staffId: ANA,
      locationId: LOCATION_ID,
      today: '2026-12-13',
      pendingOrderIds: new Set(),
    });
    expect([ana.hasShift, ana.billsPaid, ana.tips, ana.sales]).toEqual([false, 0, 0, 7500]);
    expect(ana.hasDay).toBe(true);
  });

  it('a table still open counts no sale yet; its tip is hers already', () => {
    const open = mesa5([anaCard], [move(1, 20, ANA, BETO)], BETO, false);
    const ana = mine([open], ANA);
    expect([ana.sales, ana.tips, ana.billsPaid]).toEqual([0, 750, 0]);
    expect(mine([open], BETO).open.map((t) => t.orderId)).toEqual([open.id]);
  });
});
