import {
  type CashMovement,
  centavos,
  type DecimalString,
  type Order,
  type Payment,
  type Shift,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, shiftOf, T0 } from './fixtures.testing';
import { myShiftOf } from './myShift';
import { localShiftReport } from './shiftReport';

/**
 * #1245 "Mi turno": a waiter's own numbers for the shift open now, worked out on the device from
 * the orders it holds. Every number is the corte's rule (`shiftReport.ts`) cut to one waiter, so
 * the waiters' figures add up to the cashier's corte, to the centavo.
 */

const ANA = id(300);
const BETO = id(301);
const SHIFT = shiftOf(700);
const T1 = '2026-12-13T19:00:00Z';

interface PayOf {
  n: number;
  amount: number;
  tip?: number;
  method?: Payment['method'];
  shift?: string;
  reversed?: boolean;
  at?: string;
  /** #1449: cash a waiter took at the table (`at_table`). */
  table?: boolean;
}

function pay(check: string, p: PayOf): Payment {
  return {
    ...(p.table === true ? { at_table: true } : {}),
    id: id(8000 + p.n),
    check_id: check,
    shift_id: p.shift ?? SHIFT.id,
    method: p.method ?? 'cash',
    amount: centavos(p.amount),
    tip: centavos(p.tip ?? 0),
    created_at: p.at ?? T1,
    created_by: id(302),
    device_id: SHIFT.device_id,
    ...(p.reversed === true
      ? {
          reversal: {
            at: T1,
            by: id(302),
            reason_code: 'charged_wrong',
            device_id: SHIFT.device_id,
          },
        }
      : {}),
  };
}

interface OrderOf {
  n: number;
  by?: string;
  /** Who opened it, when the table was handed over since (`by` holds it now). */
  openedBy?: string;
  status?: Order['status'];
  total: number;
  payments?: PayOf[];
  table?: string | null;
  discount?: number;
  /** Two checks of the same size: the order is split in two. */
  split?: boolean;
  flags?: Order['flags'];
  events?: unknown[];
  /** `business_date`; 2026-12-13 when not given. */
  day?: string;
}

/** A hand-over of the order, as `changeWaiter` writes it. */
const handOver = (n: number, at: string, from: string, to: string) => ({
  id: id(7000 + n),
  kind: 'waiter_changed',
  at,
  by: from,
  device_id: SHIFT.device_id,
  data: { from, to },
});

function orderOf(o: OrderOf): Order {
  const status = o.status ?? 'closed';
  const checkIds = [id(6000 + o.n), id(6100 + o.n)];
  const half = Math.floor(o.total / 2);
  const payments = (o.payments ?? []).map((p) =>
    pay((p.n % 2 === 0 && o.split === true ? checkIds[1] : checkIds[0]) ?? '', p),
  );
  const checks = (o.split === true ? checkIds : [checkIds[0]]).map((cid, i) => {
    const total = o.split === true ? (i === 0 ? half : o.total - half) : o.total;
    const paid = payments
      .filter((p) => p.check_id === cid && p.reversal == null)
      .reduce((s, p) => s + p.amount, 0);
    return {
      id: cid,
      seq: i + 1,
      in_split: true,
      status: paid >= total ? 'paid' : 'open',
      totals: {
        gross: total,
        subtotal: total,
        discount: 0,
        tax: 0,
        total,
        tip: 0,
        paid,
        due: total - paid,
      },
    };
  });
  const paid = payments.filter((p) => p.reversal == null).reduce((s, p) => s + p.amount, 0);
  return {
    id: id(5000 + o.n),
    location_id: LOCATION_ID,
    business_date: o.day ?? '2026-12-13',
    status,
    folio: `A-${String(o.n)}`,
    channel: 'dine_in',
    table_id: o.table === undefined ? id(4000 + o.n) : o.table,
    table_label: o.table === null ? null : `M${String(o.n)}`,
    assigned_to: o.by ?? ANA,
    opened_by: o.openedBy ?? o.by ?? ANA,
    opened_at: T0,
    device_id: SHIFT.device_id,
    closed_at: status === 'closed' ? T1 : null,
    lines: [],
    checks,
    payments,
    events: o.events ?? [],
    flags: o.flags ?? [],
    totals: {
      gross: o.total + (o.discount ?? 0),
      subtotal: o.total,
      discount: o.discount ?? 0,
      tax: 0,
      total: o.total,
      tip: payments.reduce((s, p) => s + (p.reversal == null ? (p.tip ?? 0) : 0), 0),
      paid,
      due: o.total - paid,
    },
  } as unknown as Order;
}

const base = (orders: Order[], more: Partial<Parameters<typeof myShiftOf>[0]> = {}) =>
  myShiftOf({
    orders,
    shifts: [SHIFT],
    staffId: ANA,
    locationId: LOCATION_ID,
    today: '2026-12-13',
    pendingOrderIds: new Set(),
    ...more,
  });

describe('myShiftOf, cash at the table (#1449)', () => {
  const TAKER = id(302); // the person `pay` writes as the one who took every payment
  const handed = (amount: number, who = TAKER) =>
    ({
      id: id(9500 + amount),
      shift_id: SHIFT.id,
      kind: 'cash_in',
      amount,
      reason_code: 'waiter_hand_in',
      from_staff_id: who,
      created_at: T1,
      created_by: BETO,
      device_id: SHIFT.device_id,
    }) as unknown as CashMovement;
  const orders = [
    orderOf({ n: 1, total: 13000, payments: [{ n: 1, amount: 13000, tip: 500, table: true }] }),
    orderOf({ n: 2, total: 5000, payments: [{ n: 2, amount: 5000 }] }), // plain drawer cash
    orderOf({ n: 3, total: 4000, payments: [{ n: 3, amount: 4000, method: 'card', table: true }] }),
  ];

  it('says how much cash she holds to hand over: what she took at the table, not card or drawer cash', () => {
    // #1576 (propina-tuya): her 5.00 cash tip is hers, so 130.00, not 135.00
    expect(base(orders, { staffId: TAKER }).toHandIn).toBe(13000);
  });

  it('takes off what the cashier received, and says nothing once it all was', () => {
    expect(base(orders, { staffId: TAKER, movements: [handed(10000)] }).toHandIn).toBe(3000);
    expect(base(orders, { staffId: TAKER, movements: [handed(13000)] }).toHandIn).toBe(0);
  });

  it('is nothing for someone who took none, and when no shift is open', () => {
    expect(base(orders, { staffId: ANA }).toHandIn).toBe(0);
    expect(base(orders, { staffId: TAKER, shifts: [] }).toHandIn).toBe(0);
  });

  // #1474: the device drops a closed shift's orders, so what a close left with her is read from
  // the close itself (`hand_ins_left`)
  const closedLeaving = (n: number, amount: number, who = TAKER) =>
    shiftOf(n, {
      status: 'closed',
      close: {
        at: T1,
        by: BETO,
        counted: [],
        counted_cash: centavos(0),
        expected_cash: centavos(0),
        difference: centavos(0),
        hand_ins_left: [{ staff_id: who, amount: centavos(amount) }],
      },
    });

  it('keeps showing what a closed shift left with her, with no shift open too', () => {
    const left = closedLeaving(701, 2500);
    const alone = base([], { staffId: TAKER, shifts: [left] });
    expect(alone).toMatchObject({ hasShift: false, toHandIn: 2500, toHandInClosed: 2500 });
    const both = base(orders, { staffId: TAKER, shifts: [SHIFT, left] });
    expect(both).toMatchObject({ toHandIn: 15500, toHandInClosed: 2500 });
  });

  // #1487 (proposed, "siguiente-turno"): a later shift received it, naming the closed one
  const lateReceipt = (n: number, amount: number, closed: string): CashMovement => ({
    id: id(800 + n),
    shift_id: SHIFT.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: TAKER,
    from_shift_id: closed,
    created_at: T1,
    created_by: BETO,
    device_id: id(900),
  });

  it('stops showing what a closed shift left once a later shift received it (#1487)', () => {
    const left = closedLeaving(704, 2500);
    const got = base([], {
      staffId: TAKER,
      shifts: [left],
      movements: [lateReceipt(1, 2500, left.id)],
    });
    expect(got).toMatchObject({ toHandIn: 0, toHandInClosed: 0 });
    // part of it: the rest is still hers; a receipt of another closed shift is not this one's
    const part = base([], {
      staffId: TAKER,
      shifts: [left],
      movements: [lateReceipt(2, 1000, left.id), lateReceipt(3, 2500, id(799))],
    });
    expect(part).toMatchObject({ toHandIn: 1500, toHandInClosed: 1500 });
    // and it is no receipt of her cash at the table in the open shift
    const both = base(orders, {
      staffId: TAKER,
      shifts: [SHIFT, left],
      movements: [lateReceipt(4, 2500, left.id)],
    });
    expect(both).toMatchObject({ toHandIn: 13000, toHandInClosed: 0 });
  });

  it('what a close left with someone else, or at another location, is not hers', () => {
    expect(base([], { staffId: TAKER, shifts: [closedLeaving(702, 2500, ANA)] }).toHandIn).toBe(0);
    const elsewhere = { ...closedLeaving(703, 2500), location_id: id(999) };
    expect(base([], { staffId: TAKER, shifts: [elsewhere] }).toHandIn).toBe(0);
  });
});

describe('myShiftOf, whose tips are whose (#1576, propina-tuya)', () => {
  const TAKER = id(302); // `pay` writes her as the one who took every payment
  // the issue's evening, scaled down: 130.00 of sales in cash at her table with 60.00 of tips,
  // and a 100.00 card sale with a 36.83 tip; she held both tables
  const day = [
    orderOf({
      n: 11,
      by: TAKER,
      total: 13000,
      payments: [{ n: 11, amount: 13000, tip: 6000, table: true }],
    }),
    orderOf({
      n: 12,
      by: TAKER,
      total: 10000,
      payments: [{ n: 12, amount: 10000, tip: 3683, method: 'card' }],
    }),
  ];
  const payout = (n: number, covers: string[], at = T1): CashMovement =>
    ({
      id: id(9700 + n),
      shift_id: SHIFT.id,
      kind: 'tip_payout',
      amount: 3683,
      reason_code: 'waiter_card_tips',
      from_staff_id: TAKER,
      covers_payment_ids: covers,
      created_at: at,
      created_by: BETO,
      device_id: SHIFT.device_id,
    }) as unknown as CashMovement;

  it('hands in the cash for her sales, keeps her cash tips, and is owed her card tips', () => {
    const mine = base(day, { staffId: TAKER, waitersCollect: true });
    expect(mine).toMatchObject({
      collects: true,
      toHandIn: 13000,
      cashTipsKept: 6000,
      cardTipsOwed: 3683,
      cardTipsPaid: 0,
    });
  });

  it('says the card tips are paid once a payout names them, whichever cashier paid', () => {
    const paid = base(day, {
      staffId: TAKER,
      waitersCollect: true,
      movements: [payout(1, [id(8012)])],
    });
    expect(paid).toMatchObject({ cardTipsOwed: 0, cardTipsPaid: 3683 });
    // a payout the server refused paid nothing it stored: still owed
    const refused = base(day, {
      staffId: TAKER,
      waitersCollect: true,
      movements: [payout(2, [id(8012)])],
      refusedMovementIds: new Set([id(9702)]),
    });
    expect(refused).toMatchObject({ cardTipsOwed: 3683, cardTipsPaid: 0 });
  });

  it('where waiters do not collect, nothing about whose tips changes', () => {
    expect(base(day, { staffId: TAKER }).collects).toBe(false);
  });
});

describe('myShiftOf', () => {
  it('counts a waiter’s paid checks, open tables and tips by method, and no one else’s', () => {
    const orders = [
      orderOf({ n: 1, total: 10000, payments: [{ n: 1, amount: 10000, tip: 1000 }] }),
      orderOf({
        n: 2,
        total: 25050,
        payments: [{ n: 2, amount: 25050, tip: 2505, method: 'card' }],
      }),
      orderOf({ n: 3, total: 3333, payments: [{ n: 3, amount: 3333 }] }),
      orderOf({ n: 4, status: 'open', total: 8000 }),
      orderOf({ n: 5, status: 'open', total: 4000 }),
      // Beto's: closed, with a tip; and an open table
      orderOf({ n: 6, by: BETO, total: 99900, payments: [{ n: 6, amount: 99900, tip: 9990 }] }),
      orderOf({ n: 7, by: BETO, status: 'open', total: 5000 }),
    ];
    const mine = base(orders);
    expect(mine.hasShift).toBe(true);
    expect(mine.sales).toBe(38383);
    expect(mine.billsPaid).toBe(3);
    expect(mine.tablesServed).toBe(5);
    expect(mine.tips).toBe(3505);
    expect(mine.tipsByMethod).toEqual([
      { method: 'cash', amount: 1000 },
      { method: 'card', amount: 2505 },
    ]);
    expect(mine.open.map((t) => t.folio)).toEqual(['A-4', 'A-5']);
    expect(mine.openOwed).toBe(12000);
    // The same orders, for Beto: his own and none of Ana's.
    const his = base(orders, { staffId: BETO });
    expect(his.sales).toBe(99900);
    expect(his.tips).toBe(9990);
    expect(his.open.map((t) => t.folio)).toEqual(['A-7']);
  });

  it('adds up, with the other waiters, to the cashier’s corte of the same shift', () => {
    const orders = [
      orderOf({
        n: 1,
        total: 12345,
        discount: 500,
        payments: [{ n: 1, amount: 12345, tip: 1235, method: 'card' }],
      }),
      orderOf({ n: 2, by: BETO, total: 777, payments: [{ n: 2, amount: 777, tip: 7 }] }),
      orderOf({ n: 3, status: 'open', total: 5000, payments: [{ n: 3, amount: 2000, tip: 300 }] }),
    ];
    const report = localShiftReport({
      shift: SHIFT,
      shifts: [SHIFT],
      orders,
      movements: [],
      names: {},
      locationName: 'x',
    });
    const a = base(orders);
    const b = base(orders, { staffId: BETO });
    expect(a.sales + b.sales).toBe(report.net_sales);
    expect(a.tips + b.tips).toBe(report.tips);
    expect(a.billsPaid + b.billsPaid).toBe(report.orders_closed);
  });

  it('a split order paid in part is an open table that owes the rest, with its tip already in', () => {
    const half = orderOf({
      n: 1,
      status: 'open',
      total: 10001,
      split: true,
      payments: [{ n: 1, amount: 5000, tip: 500 }],
    });
    const mine = base([half]);
    expect(mine.sales).toBe(0);
    expect(mine.billsPaid).toBe(0);
    expect(mine.tips).toBe(500);
    expect(mine.open).toHaveLength(1);
    expect(mine.open[0]?.owed).toBe(5001);
    expect(mine.openOwed).toBe(5001);
  });

  it('a split order paid in full on both checks is one paid check with both tips', () => {
    const whole = orderOf({
      n: 1,
      total: 10001,
      split: true,
      payments: [
        { n: 1, amount: 5000, tip: 500, method: 'card' },
        { n: 2, amount: 5001, tip: 100, method: 'cash' },
      ],
    });
    const mine = base([whole]);
    expect(mine.sales).toBe(10001);
    expect(mine.billsPaid).toBe(1);
    expect(mine.tips).toBe(600);
    expect(mine.tipsByMethod).toEqual([
      { method: 'cash', amount: 100 },
      { method: 'card', amount: 500 },
    ]);
  });

  it('leaves out a reversed payment’s tip, a cancelled order, another day and a QR payment in review', () => {
    const other = shiftOf(701, { opened_at: '2026-12-12T10:00:00Z', business_date: '2026-12-12' });
    const closedOther = {
      ...other,
      status: 'closed',
      close: { at: '2026-12-12T20:00:00Z', by: ANA },
    };
    const orders = [
      orderOf({
        n: 1,
        total: 5000,
        payments: [
          { n: 1, amount: 5000, tip: 400 },
          { n: 9, amount: 5000, tip: 900, reversed: true },
        ],
      }),
      orderOf({ n: 2, status: 'cancelled', total: 7000 }),
      orderOf({
        n: 3,
        total: 6000,
        day: '2026-12-12',
        payments: [{ n: 3, amount: 6000, tip: 600, shift: other.id, at: '2026-12-12T15:00:00Z' }],
      }),
      orderOf({
        n: 4,
        total: 2000,
        flags: ['device_qr_fact'],
        payments: [{ n: 4, amount: 2000, tip: 200, method: 'qr' }],
      }),
    ];
    const mine = base(orders, { shifts: [SHIFT, closedOther as unknown as Shift] });
    expect(mine.tips).toBe(400);
    // The corte counts the QR check's sale too (only its money waits in review).
    expect(mine.sales).toBe(7000);
    expect(mine.billsPaid).toBe(2);
  });

  it('says when no shift is open; her day’s sales and tips and the open tables still show (#1507)', () => {
    const closedShift = {
      ...SHIFT,
      status: 'closed',
      close: { at: T1, by: ANA },
    } as unknown as Shift;
    const mine = base(
      [
        orderOf({ n: 1, total: 5000, payments: [{ n: 1, amount: 5000, tip: 100 }] }),
        orderOf({ n: 2, status: 'open', total: 900 }),
      ],
      { shifts: [closedShift] },
    );
    expect(mine.hasShift).toBe(false);
    expect(mine.sales).toBe(5000);
    expect(mine.tips).toBe(100);
    expect(mine.open).toHaveLength(1);
  });

  it('a tip stays with whoever held the table when it was paid, even if it is handed over after', () => {
    // Ana's guest paid half with a $5.00 tip at T1; at T2 (later) she handed the table to Beto,
    // and his guest paid the other half with a $1.00 tip.
    const T2 = '2026-12-13T20:00:00Z';
    const split = orderOf({
      n: 1,
      by: BETO,
      openedBy: ANA,
      total: 10001,
      split: true,
      payments: [
        { n: 1, amount: 5000, tip: 500 },
        { n: 2, amount: 5001, tip: 100, at: T2 },
      ],
      events: [handOver(1, '2026-12-13T19:30:00Z', ANA, BETO)],
    });
    const ana = base([split]);
    const beto = base([split], { staffId: BETO });
    expect(ana.tips).toBe(500);
    expect(beto.tips).toBe(100);
    // #1640: so is each payment's part of the sale; the bill is Beto's "cuenta cobrada"
    expect(ana.sales).toBe(5000);
    expect(beto.sales).toBe(5001);
    expect([ana.billsPaid, beto.billsPaid]).toEqual([0, 1]);
    const report = localShiftReport({
      shift: SHIFT,
      shifts: [SHIFT],
      orders: [split],
      movements: [],
      names: {},
      locationName: 'x',
    });
    expect(ana.tips + beto.tips).toBe(report.tips);
  });

  it('a tip after two hand-overs whose fast-clock events are out of order goes to who holds the order (#1275)', () => {
    // Ana handed to Beto, then Beto to Carla; the tablet's clock ran fast, so the first event
    // carries a later time than the second. The order itself says Carla holds it.
    const CARLA = id(8800);
    const T2 = '2026-12-13T20:00:00Z';
    const order = orderOf({
      n: 1,
      by: CARLA,
      openedBy: ANA,
      total: 4000,
      payments: [{ n: 1, amount: 4000, tip: 400, at: T2 }],
      events: [
        handOver(1, '2026-12-13T19:31:00Z', ANA, BETO),
        handOver(2, '2026-12-13T19:30:00Z', BETO, CARLA),
      ],
    });
    expect(base([order], { staffId: CARLA }).tips).toBe(400);
    expect(base([order], { staffId: BETO }).tips).toBe(0);
    expect(base([order], { staffId: ANA }).tips).toBe(0);
  });

  it('counts a payment taken after its shift closed in the open shift that holds its drawer, like the corte', () => {
    const first = shiftOf(710, { opened_at: '2026-12-13T10:00:00Z' });
    const closed = {
      ...first,
      status: 'closed',
      close: { at: '2026-12-13T17:00:00Z', by: ANA },
    } as unknown as Shift;
    const second = shiftOf(711, { opened_at: '2026-12-13T17:30:00Z' });
    const late = orderOf({
      n: 1,
      total: 4000,
      payments: [{ n: 1, amount: 4000, tip: 400, shift: first.id }],
    });
    const mine = base([late], { shifts: [closed, second] });
    const report = localShiftReport({
      shift: second,
      shifts: [closed, second],
      orders: [late],
      movements: [],
      names: {},
      locationName: 'x',
    });
    expect(report.tips).toBe(400);
    expect(mine.tips).toBe(400);
  });

  it('counts what is still only on this device, and what the server refused', () => {
    const orders = [
      orderOf({ n: 1, total: 5000, payments: [{ n: 1, amount: 5000 }] }),
      orderOf({ n: 2, status: 'cancelled', total: 900 }),
    ];
    const mine = base(orders, {
      pendingOrderIds: new Set([id(5001)]),
      refusedOrderIds: new Set([id(5002)]),
    });
    expect(mine.pendingOrders).toBe(1);
    expect(mine.refusedOrders).toBe(1);
  });

  it('counts what is still only on this device', () => {
    const orders = [
      orderOf({ n: 1, total: 5000, payments: [{ n: 1, amount: 5000 }] }),
      orderOf({ n: 2, status: 'open', total: 900 }),
      orderOf({ n: 3, by: BETO, total: 900, payments: [{ n: 3, amount: 900 }] }),
    ];
    const mine = base(orders, {
      pendingOrderIds: new Set([id(5001), id(5002), id(5003)]),
    });
    expect(mine.pendingOrders).toBe(2);
    expect(base(orders).pendingOrders).toBe(0);
  });

  it('keeps every sum in whole centavos when the amounts are awkward', () => {
    const orders = Array.from({ length: 7 }, (_, i) =>
      orderOf({ n: i + 1, total: 3333, payments: [{ n: i + 1, amount: 3333, tip: 333 }] }),
    );
    const mine = base(orders);
    expect(mine.sales).toBe(23331);
    expect(mine.tips).toBe(2331);
    expect(Number.isInteger(mine.sales) && Number.isInteger(mine.tips)).toBe(true);
  });
});

describe('myShiftOf, dollars at the table (TM-2105)', () => {
  const TAKER = id(302);
  // US$20.00 at 17.25 ($345.00) for a $260.00 bill; she gave $85.00 from her pocket
  const inDollars = (o: Order): Order => ({
    ...o,
    payments: (o.payments ?? []).map((p) => ({
      ...p,
      usd: { amount: centavos(2000), rate: '17.25' as DecimalString },
      tendered: centavos(34500),
      change: centavos(8500),
    })),
  });
  const orders = [
    inDollars(orderOf({ n: 1, total: 26000, payments: [{ n: 1, amount: 26000, table: true }] })),
  ];

  it('says the dollars she holds, and what they were worth when taken', () => {
    const mine = base(orders, { staffId: TAKER });
    expect(mine.toHandIn).toBe(26000);
    expect(mine.toHandInUsd).toEqual({ amount: 2000, tendered: 34500 });
  });

  it('none once the cashier received them', () => {
    const got = {
      id: id(9601),
      shift_id: SHIFT.id,
      kind: 'cash_in',
      amount: 26000,
      reason_code: 'waiter_hand_in',
      from_staff_id: TAKER,
      covers_payment_ids: [id(8001)],
      created_at: T1,
      created_by: BETO,
      device_id: SHIFT.device_id,
    } as unknown as CashMovement;
    expect(base(orders, { staffId: TAKER, movements: [got] }).toHandInUsd).toEqual({
      amount: 0,
      tendered: 0,
    });
  });

  // "Entregaste" (TM-2100) reads the receipt's dollars from the payments the device holds
  const receivedOf = (amount: number, covers: string[], n = 9701) =>
    ({
      id: id(n),
      shift_id: SHIFT.id,
      kind: 'cash_in',
      amount,
      reason_code: 'waiter_hand_in',
      from_staff_id: TAKER,
      covers_payment_ids: covers,
      created_at: T1,
      created_by: BETO,
      device_id: SHIFT.device_id,
    }) as unknown as CashMovement;
  const handed = (list: Order[], movements: CashMovement[]) =>
    base(list, { staffId: TAKER, movements, dayOf: () => '2026-12-13' }).handedIn;
  // a second bill: US$10.00 at 17.25 ($172.50) for $100.00, $72.50 change
  const second = {
    ...orderOf({ n: 2, total: 10000, payments: [{ n: 2, amount: 10000, table: true }] }),
  };
  const both = [
    ...orders,
    {
      ...second,
      payments: (second.payments ?? []).map((p) => ({
        ...p,
        usd: { amount: centavos(1000), rate: '17.25' as DecimalString },
        tendered: centavos(17250),
        change: centavos(7250),
      })),
    },
  ];

  it('her "Entregaste" line names the dollars one receipt took', () => {
    expect(handed(orders, [receivedOf(26000, [id(8001)])])).toMatchObject([
      { amount: 26000, usd: { amount: 2000, tendered: 34500 } },
    ]);
  });

  it('and the dollars of several payments it took together', () => {
    expect(handed(both, [receivedOf(36000, [id(8001), id(8002)])])).toMatchObject([
      { amount: 36000, usd: { amount: 3000, tendered: 51750 } },
    ]);
  });

  it('a receipt corrected below what it names took no dollars', () => {
    const got = receivedOf(26000, [id(8001)]);
    const fix = {
      id: id(9702),
      shift_id: SHIFT.id,
      kind: 'correction',
      amount: -1000,
      reason_code: 'counted_wrong',
      corrects_id: got.id,
      created_at: T1,
      created_by: BETO,
      device_id: SHIFT.device_id,
    } as unknown as CashMovement;
    const [line] = handed(orders, [got, fix]);
    expect(line?.amount).toBe(25000);
    expect(line?.usd).toBeUndefined();
  });
});
