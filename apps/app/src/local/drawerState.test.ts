import { centavos, type Order, type Payment, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  askFloatFocus,
  drawerStateOf,
  earlyCashOf,
  showsDrawerClosed,
  takeFloatFocus,
} from './drawerState';

/**
 * #1954 (proposed, recommended default "caja-cerrada", waiter loop r83): a fresh tablet whose own
 * drawer is not open says so to who may open it, and Caja tells the cash it took meanwhile into
 * another register's open drawer (that drawer's corte counts it: contract 5.5, #1250).
 */
const HERE = 'dev-fresh';
const LOC = 'loc-1';
const shift = (id: string, device: string, openedAt: string, over: Partial<Shift> = {}): Shift =>
  ({
    id,
    location_id: LOC,
    device_id: device,
    opened_at: openedAt,
    opened_by: `staff-${device}`,
    status: 'open',
    opening_float: 50000,
    business_date: '2026-12-28',
    ...over,
  }) as Shift;
const pay = (id: string, over: Partial<Payment>): Payment =>
  ({
    id,
    check_id: 'c1',
    shift_id: 'beto',
    method: 'cash',
    amount: 8500,
    tip: 0,
    at_table: false,
    created_at: '2026-12-28T15:00:00Z',
    created_by: 'mariana',
    device_id: HERE,
    reversal: null,
    ...over,
  }) as Payment;
const order = (payments: Payment[], over: Partial<Order> = {}): Order =>
  ({ id: 'o1', location_id: LOC, payments, ...over }) as Order;

const BETO = shift('beto', 'dev-caja', '2026-12-28T13:00:00Z');

describe('this tablet drawer (#1954)', () => {
  it('is open when the shift a payment here goes into was opened on this tablet', () => {
    const mine = shift('mine', HERE, '2026-12-28T16:00:00Z');
    expect(drawerStateOf(mine, HERE, new Map())).toEqual({ mine: true, other: null });
  });

  it('is closed with another register open: the cash would go to that drawer, by its opener', () => {
    const names = new Map([['staff-dev-caja', 'Beto']]);
    expect(drawerStateOf(BETO, HERE, names)).toEqual({
      mine: false,
      other: { shiftId: 'beto', name: 'Beto' },
    });
  });

  it('is closed with no drawer open anywhere', () => {
    expect(drawerStateOf(null, HERE, new Map())).toEqual({ mine: false, other: null });
  });

  it('says "Caja cerrada" only to who may open a shift, once read', () => {
    const closed = { mine: false, other: null };
    expect(showsDrawerClosed(['pos.sell', 'pos.pay', 'pos.shift'], closed)).toBe(true);
    // a waiter who collects at the table has no drawer of her own to open
    expect(showsDrawerClosed(['pos.sell', 'pos.pay'], closed)).toBe(false);
    expect(showsDrawerClosed(['pos.shift'], { mine: true, other: null })).toBe(false);
    expect(showsDrawerClosed(['pos.shift'], null)).toBe(false);
  });
});

describe('cash taken before this drawer opened (#1954)', () => {
  it('sums the live cash this tablet charged into another open drawer, amount and tip, in centavos', () => {
    const orders = [
      order([pay('p1', {}), pay('p2', { amount: centavos(12050), tip: centavos(1205) })]),
      order([pay('p3', { amount: centavos(999) })], { id: 'o2' }),
    ];
    expect(earlyCashOf(orders, [BETO], HERE, LOC)).toEqual([
      { shiftId: 'beto', openedBy: 'staff-dev-caja', amount: 8500 + 12050 + 1205 + 999 },
    ]);
  });

  it('counts only what came before this tablet opened its own drawer', () => {
    const mine = shift('mine', HERE, '2026-12-28T16:00:00Z');
    const orders = [
      order([
        pay('before', { created_at: '2026-12-28T15:59:59Z' }),
        // a payment stamped later went into this tablet's own drawer, never Beto's
        pay('after', { created_at: '2026-12-28T16:00:01Z', amount: centavos(7000) }),
      ]),
    ];
    expect(earlyCashOf(orders, [BETO, mine], HERE, LOC)).toEqual([
      { shiftId: 'beto', openedBy: 'staff-dev-caja', amount: 8500 },
    ]);
  });

  it('leaves out card, reversed, at-the-table, other tablets, other locations and closed drawers', () => {
    const closed = shift('old', 'dev-caja', '2026-12-27T13:00:00Z', { status: 'closed' });
    const orders = [
      order([
        pay('card', { method: 'card' }),
        pay('undone', {
          reversal: { at: '2026-12-28T15:01:00Z' } as NonNullable<Payment['reversal']>,
        }),
        pay('waiter', { at_table: true }),
        pay('other-tablet', { device_id: 'dev-caja' }),
        pay('into-closed', { shift_id: 'old' }),
      ]),
      order([pay('elsewhere', {})], { id: 'o3', location_id: 'loc-2' }),
    ];
    expect(earlyCashOf(orders, [BETO, closed], HERE, LOC)).toEqual([]);
  });
});

describe('"Caja cerrada" takes the float field to Caja (#1954)', () => {
  it('focuses it once, for the form that opens within seconds of the tap', () => {
    askFloatFocus(1000);
    expect(takeFloatFocus(3000)).toBe(true);
    expect(takeFloatFocus(3100)).toBe(false);
    askFloatFocus(1000);
    expect(takeFloatFocus(7000)).toBe(false);
  });
});
