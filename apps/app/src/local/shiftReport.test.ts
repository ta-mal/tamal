import type { CashMovement, Order, Payment, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import {
  cardsWithoutReference,
  corteReasonWords,
  localShiftReport,
  shiftReportLines,
} from './shiftReport';

const SHIFT = id(700);
const BETO = id(300);

const shift = {
  id: SHIFT,
  location_id: LOCATION_ID,
  device_id: id(900),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: BETO,
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
} as Shift;

function pay(n: number, method: Payment['method'], amount: number, tip = 0): Payment {
  return {
    id: id(1000 + n),
    check_id: id(1),
    amount: centavos(amount),
    tip: centavos(tip),
    method,
    shift_id: SHIFT,
    created_by: BETO,
  } as Payment;
}

function movement(n: number, kind: CashMovement['kind'], amount: number): CashMovement {
  return {
    id: id(800 + n),
    shift_id: SHIFT,
    kind,
    amount: centavos(amount),
    reason_code: 'supplies',
    created_at: T0,
    created_by: BETO,
    device_id: id(900),
  };
}

function order(n: number, total: number, tax: number, payments: Payment[]): Order {
  return {
    id: id(500 + n),
    status: 'closed',
    location_id: LOCATION_ID,
    business_date: '2026-12-13',
    device_id: id(900),
    closed_at: T0,
    lines: [],
    payments,
    totals: { total: centavos(total), tax: centavos(tax), discount: centavos(0) },
  } as unknown as Order;
}

describe('the corte worked out on the tablet', () => {
  const report = localShiftReport({
    shift,
    shifts: [shift],
    orders: [
      order(1, 50000, 6897, [pay(1, 'cash', 50000, 2000)]),
      order(2, 30000, 4138, [pay(2, 'card', 30000, 3000)]),
    ],
    // #1760: a correction counts only when it corrects a movement of the drawer (the contract
    // requires `corrects_id`)
    movements: [
      movement(1, 'cash_out', 45000),
      { ...movement(2, 'correction', 40500), corrects_id: id(801) },
    ],
    names: { [BETO]: 'Beto' },
    locationName: 'Centro',
  });

  it('adds sales, methods and tips in centavos', () => {
    expect(report).toMatchObject({ net_sales: 80000, tax: 11035, tips: 5000, orders_closed: 2 });
    expect(report.by_method).toEqual([
      { method: 'cash', count: 1, amount: 50000, tips: 2000 },
      { method: 'card', count: 1, amount: 30000, tips: 3000 },
    ]);
  });

  it('lists each courtesy with the person and the reason, and prints them (#169, #847)', () => {
    const MARISOL = id(301);
    const free = order(4, 3000, 414, [pay(4, 'card', 3000)]);
    free.lines = [
      {
        id: id(600),
        name: 'Gringa',
        qty: '1',
        amounts: { discount: centavos(4500) },
        discount: {
          kind: 'courtesy',
          reason_code: 'birthday',
          at: T0,
          by: BETO,
          authorized_by: MARISOL,
        },
      },
    ] as unknown as NonNullable<Order['lines']>;
    free.folio = 'A-0004';
    const withCourtesy = localShiftReport({
      shift,
      shifts: [shift],
      orders: [free],
      movements: [],
      names: { [BETO]: 'Beto', [MARISOL]: 'Marisol' },
      locationName: 'Centro',
    });
    expect(withCourtesy.courtesies).toBe(4500);
    expect(withCourtesy.courtesy_items).toEqual([
      expect.objectContaining({
        order_id: free.id,
        folio: 'A-0004',
        line_id: id(600),
        name: 'Gringa',
        amount: 4500,
        reason_code: 'birthday',
        by: BETO,
        authorized_by: MARISOL,
      }),
    ]);
    expect(withCourtesy.courtesy_items_omitted).toBe(0);
    expect(withCourtesy.staff_names).toMatchObject({ [BETO]: 'Beto', [MARISOL]: 'Marisol' });
  });

  it('puts the discount reasons in words for the corte, cash reasons too', () => {
    expect(
      corteReasonWords({
        discount_reasons: [{ code: 'birthday', label_es: 'Cumpleaños' }],
        cash_movement_reasons: [{ code: 'supplies', label_es: 'Insumos' }],
      }),
    ).toEqual({ birthday: 'Cumpleaños', supplies: 'Insumos' });
    expect(corteReasonWords({})).toEqual({});
  });

  it('lists a payment by QR by method, after the others, and never in the drawer (#870)', () => {
    const withQr = localShiftReport({
      shift,
      shifts: [shift],
      orders: [
        order(1, 50000, 6897, [pay(1, 'cash', 50000, 2000)]),
        order(3, 20000, 2759, [pay(3, 'qr', 20000, 1000)]),
      ],
      movements: [],
      names: { [BETO]: 'Beto' },
      locationName: 'Centro',
    });
    expect(withQr.by_method).toEqual([
      { method: 'cash', count: 1, amount: 50000, tips: 2000 },
      { method: 'qr', count: 1, amount: 20000, tips: 1000 },
    ]);
    expect(withQr.expected_cash).toBe(100000 + 50000 + 2000);
  });

  it('lists a movement whose time cannot be read after the ones that can be (#1009)', () => {
    const unreadable = { ...movement(1, 'cash_out', 100), created_at: 'no time' as never };
    const real = movement(2, 'cash_out', 200);
    const listed = localShiftReport({
      shift,
      shifts: [shift],
      orders: [],
      movements: [unreadable, real],
      names: { [BETO]: 'Beto' },
      locationName: 'Centro',
    }).cash_movements.map((m) => m.id);
    expect(listed).toEqual([real.id, unreadable.id]);
  });

  it('expects the float, the cash taken with its tip, and the movements (a correction as typed)', () => {
    // 100000 + 50000 + 2000 - 45000 + 40500
    expect(report.expected_cash).toBe(147500);
    expect(report.counted_cash).toBeNull();
  });

  it('keeps the cash it was counted against once a pull dropped the closed shift orders', () => {
    const closed = {
      ...shift,
      status: 'closed',
      close: {
        at: T0,
        by: BETO,
        counted_cash: centavos(152000),
        expected_cash: centavos(152000),
        difference: centavos(0),
      },
    } as Shift;
    const later = localShiftReport({
      shift: closed,
      shifts: [closed],
      orders: [],
      movements: [],
      names: {},
      locationName: 'Centro',
    });
    expect(later.expected_cash).toBe(152000);
    expect(later.difference).toBe(0);
  });

  it('lists cash movements by the microsecond, as the server does (#989)', () => {
    const early = { ...movement(5, 'cash_out', 100), created_at: '2026-12-13T18:00:00.000400Z' };
    const later = { ...movement(3, 'cash_out', 200), created_at: '2026-12-13T18:00:00.000900Z' };
    const listed = localShiftReport({
      shift,
      shifts: [shift],
      orders: [],
      movements: [later, early],
      names: { [BETO]: 'Beto' },
      locationName: 'Centro',
    });
    // ids say the opposite (803 < 805): only the sub-millisecond time puts `early` first
    expect(listed.cash_movements.map((m) => m.id)).toEqual([early.id, later.id]);
  });

  it('prints with the ticket, the correction in the list', () => {
    const text = shiftReportLines(
      report,
      {
        businessName: 'Taquería',
        location: { name: 'Centro', timezone: 'America/Mexico_City' },
        staff: { [BETO]: 'Beto' },
        reasons: { supplies: 'Compra de insumos' },
      },
      T0,
    ).join('\n');
    expect(text).toContain('Beto');
    expect(text).toContain('405.00');
  });
});

describe('card payments with no reference (D21)', () => {
  const withRef = (n: number, amount: number): Payment => ({
    ...pay(n, 'card', amount),
    reference: '4242',
  });
  const input = (payments: Payment[]) => ({
    shift,
    shifts: [shift],
    orders: [order(1, 100000, 0, payments)],
    movements: [],
    names: { [BETO]: 'Beto' },
    locationName: 'Centro',
  });

  it('counts only card payments without a reference, the parts adding up in centavos', () => {
    const none = pay(1, 'card', 10001);
    const blank = { ...pay(2, 'card', 20002), reference: null } as Payment;
    const found = cardsWithoutReference(
      input([none, blank, withRef(3, 30003), pay(4, 'cash', 40004)]),
    );
    expect(found).toEqual({ count: 2, amount: 30003 });
  });

  it('is empty when every card payment has its reference', () => {
    expect(cardsWithoutReference(input([withRef(1, 5000)]))).toEqual({ count: 0, amount: 0 });
  });

  it('leaves out a reversed payment, as the money does', () => {
    const reversed = {
      ...pay(1, 'card', 7000),
      reversal: { at: T0, by: BETO, reason: 'x' },
    } as unknown as Payment;
    expect(cardsWithoutReference(input([reversed, pay(2, 'card', 1000)]))).toEqual({
      count: 1,
      amount: 1000,
    });
  });
});
