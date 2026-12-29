import { readFileSync } from 'node:fs';
import type { CashMovement, Order, Payment, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { localShiftReport } from './shiftReport';
import { expectedCashOf, expectedUsdOf, shiftsById, standingUsdCount } from './shiftRules';

/** A value the vectors file must hold; a missing one fails the test where it is read. */
function must<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error(`missing ${what}`);
  return value;
}

/**
 * TM-2105 (proposed): the corte's pesos and dollars on the tablet, on the cases the server works
 * out (`packages/pos-core/tests/vectors/dollars.json`, `corte`; the Python harness is
 * `packages/pos-core/tests/test_dollars_2105.py`): the pesos leave the guest's dollars out and
 * keep the peso change, the dollars are counted apart, a waiter's dollars at the table are in the
 * drawer whose receipt names them, a reversal before the close is as if never taken.
 */
const FILE = new URL('../../../../packages/pos-core/tests/vectors/dollars.json', import.meta.url);

interface PaySpec {
  id: number;
  method: Payment['method'];
  amount: number;
  tip: number;
  tendered: number | null;
  change: number | null;
  usd: { amount: number; rate: string } | null;
  at_table: boolean;
  reversed: 'before_close' | 'after_close' | null;
}

interface Case {
  name: string;
  opening_float: number;
  payments: PaySpec[];
  receipts: { amount: number; covers: number[]; correction?: number | null }[];
  close?: { counted_cash: number; counted_usd: number | null };
  expect: {
    expected_cash: number;
    expected_usd: number;
    counted_usd: number | null;
    usd_difference: number | null;
  };
}

/** A closed shift leaves a waiter's dollars with her; a later shift receives what it left. */
interface LeftCase {
  name: string;
  opening_float: number;
  payment: PaySpec;
  left: { amount: number; payments: { id: number; amount: number }[] };
  receipts: { amount: number }[];
  expect: { expected_cash: number; expected_usd: number };
}

const { corte, left_cash: leftCash } = JSON.parse(readFileSync(FILE, 'utf8')) as {
  corte: Case[];
  left_cash: LeftCase[];
};

const T0 = Date.parse('2026-12-01T20:00:00Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const SHIFT = id(8001);
const CASHIER = id(300);
const WAITER = id(301);
const MANAGER = id(302);
const DEVICE = id(900);
const payId = (n: number) => id(6000 + n);
const REVERSED = { before_close: 120, after_close: 400 } as const;

function payment(spec: PaySpec): Payment {
  return {
    id: payId(spec.id),
    check_id: id(1),
    shift_id: SHIFT,
    method: spec.method,
    amount: spec.amount,
    tip: spec.tip,
    tendered: spec.tendered,
    change: spec.change,
    usd: spec.usd,
    at_table: spec.at_table,
    created_at: at(60 + spec.id),
    created_by: spec.at_table ? WAITER : CASHIER,
    device_id: DEVICE,
    reversal:
      spec.reversed === null
        ? null
        : {
            at: at(REVERSED[spec.reversed] + spec.id),
            by: MANAGER,
            reason_code: 'wrong_method',
          },
  } as Payment;
}

function world(each: Case): { shift: Shift; orders: Order[]; movements: CashMovement[] } {
  const payments = each.payments.map(payment);
  const total = payments.reduce((sum, p) => sum + p.amount, 0);
  const order = {
    id: id(5001),
    status: 'closed',
    location_id: LOCATION_ID,
    business_date: '2026-12-01',
    device_id: DEVICE,
    closed_at: at(200),
    lines: [],
    payments,
    totals: { total, tax: 0, discount: 0 },
  } as unknown as Order;
  const shift = {
    id: SHIFT,
    location_id: LOCATION_ID,
    device_id: DEVICE,
    business_date: '2026-12-01',
    opened_at: at(0),
    opened_by: CASHIER,
    opening_float: each.opening_float,
    status: each.close === undefined ? 'open' : 'closed',
    close:
      each.close === undefined
        ? null
        : {
            at: at(300),
            by: CASHIER,
            counted_cash: each.close.counted_cash,
            // the device's sums, as a tablet writes them when it closes
            expected_cash: each.expect.expected_cash,
            difference: each.close.counted_cash - each.expect.expected_cash,
            counted_usd: each.close.counted_usd,
            expected_usd: each.expect.expected_usd,
          },
    updated_at: at(0),
    flags: [],
  } as unknown as Shift;
  const movements = each.receipts.map(
    (r, n) =>
      ({
        id: id(7001 + n),
        shift_id: SHIFT,
        kind: 'cash_in',
        amount: r.amount,
        reason_code: 'waiter_hand_in',
        from_staff_id: WAITER,
        covers_payment_ids: r.covers.map(payId),
        created_at: at(151 + n),
        created_by: CASHIER,
        device_id: DEVICE,
      }) as CashMovement,
  );
  const corrections = each.receipts.flatMap((r, n) =>
    r.correction == null
      ? []
      : [
          {
            id: id(7051 + n),
            shift_id: SHIFT,
            kind: 'correction',
            amount: r.correction,
            reason_code: 'typo',
            corrects_id: id(7001 + n),
            created_at: at(161 + n),
            created_by: CASHIER,
            device_id: DEVICE,
          } as CashMovement,
        ],
  );
  return { shift, orders: [order], movements: [...movements, ...corrections] };
}

const SECOND = id(8002);

/** As the server's `_left_world`: shift 1 closes leaving her payment with her; shift 2 receives. */
function leftWorld(each: LeftCase) {
  const pay = payment(each.payment);
  const order = {
    id: id(5001),
    status: 'closed',
    location_id: LOCATION_ID,
    business_date: '2026-12-01',
    device_id: DEVICE,
    closed_at: at(200),
    lines: [],
    payments: [pay],
    totals: { total: pay.amount, tax: 0, discount: 0 },
  } as unknown as Order;
  const base = {
    location_id: LOCATION_ID,
    business_date: '2026-12-01',
    opened_by: CASHIER,
    opening_float: each.opening_float,
    updated_at: at(0),
    flags: [],
  };
  const first = {
    ...base,
    id: SHIFT,
    device_id: DEVICE,
    opened_at: at(0),
    status: 'closed',
    close: {
      at: at(300),
      by: CASHIER,
      counted_cash: each.opening_float,
      expected_cash: each.opening_float,
      difference: 0,
      hand_ins_left: [
        {
          staff_id: WAITER,
          amount: each.left.amount,
          payments: each.left.payments.map((x) => ({ payment_id: payId(x.id), amount: x.amount })),
        },
      ],
    },
  } as unknown as Shift;
  const second = {
    ...base,
    id: SECOND,
    device_id: id(901),
    opened_at: at(350),
    status: 'open',
    close: null,
  } as unknown as Shift;
  const movements = each.receipts.map(
    (r, n) =>
      ({
        id: id(7001 + n),
        shift_id: SECOND,
        kind: 'cash_in',
        amount: r.amount,
        reason_code: 'waiter_hand_in',
        from_staff_id: WAITER,
        from_shift_id: SHIFT,
        created_at: at(401 + n),
        created_by: CASHIER,
        device_id: id(901),
      }) as CashMovement,
  );
  return { first, second, orders: [order], movements };
}

describe('the dollars in the corte (vectors/dollars.json)', () => {
  it('has the cases the contract names', () => {
    expect(corte.length).toBeGreaterThanOrEqual(10);
    const names = corte.map((c) => c.name).join(' | ');
    expect(names).toContain('reversed before the close');
    expect(names).toContain('reversed after the close');
    expect(names).toContain('at-table dollar payment received by a receipt');
  });

  it.each(corte)('$name: pesos and dollars expected', (each) => {
    const { shift, orders, movements } = world(each);
    const known = shiftsById([shift]);
    expect(expectedCashOf(shift, orders, movements, known, [])).toBe(each.expect.expected_cash);
    expect(expectedUsdOf(shift, orders, movements, known, [])).toBe(each.expect.expected_usd);
  });

  it.each(corte)('$name: the corte', (each) => {
    const { shift, orders, movements } = world(each);
    const report = localShiftReport({
      shift,
      shifts: [shift],
      orders,
      movements,
      names: {},
      locationName: 'Centro',
    });
    expect(report.expected_cash).toBe(each.expect.expected_cash);
    expect(report.expected_usd).toBe(each.expect.expected_usd);
    expect(report.counted_usd).toBe(each.expect.counted_usd);
    expect(report.usd_difference).toBe(each.expect.usd_difference);
    // a dollar payment is cash at its peso value: `by_method` is unchanged
    const live = (must(orders[0], 'order').payments ?? []).filter(
      (p) => p.method === 'cash' && p.at_table !== true && p.reversal == null,
    );
    const row = report.by_method.find((m) => m.method === 'cash');
    if (live.length > 0) expect(row?.amount).toBe(live.reduce((s, p) => s + p.amount, 0));
  });

  it('has the corrected-receipt cases', () => {
    const names = corte.map((c) => c.name).join(' | ');
    expect(names).toContain('corrected to nothing brings no dollars');
    expect(names).toContain('corrected below what it covers brings no dollars');
  });

  it('a receipt of another waiter does not bring her dollars', () => {
    const each = must(
      corte.find((c) => c.name.startsWith('at-table dollar payment rec')),
      'case',
    );
    const { shift, orders, movements } = world(each);
    const wrong = movements.map((m) => ({ ...m, from_staff_id: MANAGER }));
    expect(expectedUsdOf(shift, orders, wrong, shiftsById([shift]), [])).toBe(0);
  });

  it('two receipts naming one payment bring its dollars, and take its pesos, once', () => {
    const each = must(
      corte.find((c) => c.name.startsWith('at-table dollar payment rec')),
      'case',
    );
    const { shift, orders, movements } = world(each);
    const twice = [...movements, { ...must(movements[0], 'receipt'), id: id(7099) }];
    const known = shiftsById([shift]);
    expect(expectedUsdOf(shift, orders, twice, known, [])).toBe(2000);
    // as the server's (`test_two_receipts_naming_one_payment_bring_its_dollars_once`)
    expect(expectedCashOf(shift, orders, twice, known, [])).toBe(95500);
  });
});

describe('dollars a closed shift left with a waiter (vectors/dollars.json, left_cash)', () => {
  it('has the cases', () => {
    expect(leftCash.length).toBeGreaterThanOrEqual(3);
  });

  it.each(leftCash)('$name', (each) => {
    const { first, second, orders, movements } = leftWorld(each);
    const known = shiftsById([first, second]);
    expect(expectedCashOf(second, orders, movements, known, [])).toBe(each.expect.expected_cash);
    expect(expectedUsdOf(second, orders, movements, known, [])).toBe(each.expect.expected_usd);
    expect(expectedUsdOf(first, orders, movements, known, [])).toBe(0);
    const report = localShiftReport({
      shift: second,
      shifts: [first, second],
      orders,
      movements,
      names: {},
      locationName: 'Centro',
    });
    expect([report.expected_cash, report.expected_usd]).toEqual([
      each.expect.expected_cash,
      each.expect.expected_usd,
    ]);
  });
});

describe('the dollars counted by a recount', () => {
  it('a server recount with no dollar count keeps the close’s (`standing_usd_count`)', () => {
    const each = must(
      corte.find((c) => c.name.startsWith('drawer dollar payment with change')),
      'case',
    );
    const { shift } = world(each);
    const close = must(shift.close, 'close');
    const recounted = {
      ...shift,
      recount: {
        device_id: DEVICE,
        received_at: at(500),
        close: { ...close, at: at(500), counted_usd: null },
      },
    } as Shift;
    expect(standingUsdCount(recounted)).toBe(2000);
    const counted = {
      ...recounted,
      recount: {
        ...must(recounted.recount, 'recount'),
        close: { ...close, at: at(500), counted_usd: 1500 },
      },
    } as Shift;
    expect(standingUsdCount(counted)).toBe(1500);
  });
});
