import type { Order, OrderEvent, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { holderAtClose, salesByWaiter } from './waiterSales';

/**
 * #1640 (proposed, recommended default "venta-por-cobro"): a closed bill's sale split by who held
 * the table when each standing payment was taken (`waiterAt`, the verified hand-overs of #1602),
 * capped at the total, earliest first; what the payments leave is the holder at the close's.
 * Parity with `packages/pos-core/tests/test_waiter_sales_1640.py`; the server sets the
 * `unproven` marks, so here they are given. Fixed clocks.
 */

const ANA = id(15);
const BETO = id(16);
const PEDRO = id(11);
const TOTAL = 15000;
const HALF = 7500;
const BASE = Date.parse('2026-12-01T20:00:00Z');
const at = (s: number) => new Date(BASE + s * 1000).toISOString();

const move = (n: number, s: number, from: string, to: string, more: object = {}) =>
  ({
    id: id(5000 + n),
    kind: 'waiter_changed',
    at: at(s),
    by: from,
    device_id: id(900),
    data: { from, to },
    ...more,
  }) as unknown as OrderEvent;

const pay = (n: number, s: number, amount: number, by: string, more: object = {}) =>
  ({
    id: id(6000 + n),
    check_id: id(1),
    method: 'cash',
    amount,
    tip: 0,
    created_at: at(s),
    created_by: by,
    ...more,
  }) as unknown as Payment;

const table = (payments: Payment[], events: OrderEvent[], total = TOTAL) =>
  ({
    id: id(7000),
    location_id: LOCATION_ID,
    status: 'closed',
    opened_by: ANA,
    assigned_to: ANA,
    payments,
    events,
    totals: { total },
  }) as unknown as Order;

const plain = (shares: Map<string, number>) => Object.fromEntries(shares);

describe('#1640 whose sale a closed bill is', () => {
  it('round 17: each payment is the sale of who held the table when it was taken', () => {
    const held = table(
      [pay(1, 10, HALF, ANA, { method: 'card', tip: 750 }), pay(2, 30, TOTAL - HALF, BETO)],
      [move(1, 20, ANA, BETO)],
    );
    expect(plain(salesByWaiter(held))).toEqual({ [ANA]: HALF, [BETO]: TOTAL - HALF });
    expect(holderAtClose(held)).toBe(BETO);
  });

  it('two devices in any order end the same', () => {
    const facts = [pay(1, 10, HALF, ANA), pay(2, 30, TOTAL - HALF, BETO)];
    const one = table(facts, [move(1, 20, ANA, BETO)]);
    const two = table([...facts].reverse(), [move(1, 20, ANA, BETO)]);
    expect(plain(salesByWaiter(one))).toEqual(plain(salesByWaiter(two)));
  });

  it('an unverified hand-over moves no sale', () => {
    const forged = table(
      [pay(1, 10, HALF, ANA), pay(2, 30, TOTAL - HALF, BETO)],
      [move(1, 20, ANA, BETO, { by: PEDRO, unproven: true })],
    );
    expect(plain(salesByWaiter(forged))).toEqual({ [ANA]: TOTAL });
    expect(holderAtClose(forged)).toBe(ANA);
  });

  it('a hand-over and then its undo', () => {
    const back = [move(1, 20, ANA, BETO), move(2, 25, BETO, ANA, { by: ANA })];
    const none = table([pay(1, 10, HALF, ANA), pay(2, 30, TOTAL - HALF, ANA)], back);
    expect(plain(salesByWaiter(none))).toEqual({ [ANA]: TOTAL });
    expect(holderAtClose(none)).toBe(ANA);
    const between = table([pay(1, 22, HALF, BETO), pay(2, 30, TOTAL - HALF, ANA)], back);
    expect(plain(salesByWaiter(between))).toEqual({ [BETO]: HALF, [ANA]: TOTAL - HALF });
  });

  it('a payment on the hand-over’s millisecond is the receiver’s', () => {
    const same = table(
      [pay(1, 19.999, HALF, ANA), pay(2, 20, TOTAL - HALF, BETO)],
      [move(1, 20, ANA, BETO)],
    );
    expect(plain(salesByWaiter(same))).toEqual({ [ANA]: HALF, [BETO]: TOTAL - HALF });
  });

  it('the shares never pass the total; what no payment covers is the holder’s', () => {
    const reversed = pay(3, 5, TOTAL, BETO, { reversal: { at: at(6) } });
    const over = table(
      [reversed, pay(1, 10, TOTAL - 100, ANA), pay(2, 30, 500, BETO)],
      [move(1, 20, ANA, BETO)],
    );
    expect(plain(salesByWaiter(over))).toEqual({ [ANA]: TOTAL - 100, [BETO]: 100 });
    expect(plain(salesByWaiter(table([], [move(1, 20, ANA, BETO)])))).toEqual({ [BETO]: TOTAL });
    const nobody = table([], [move(1, 20, ANA, 'x')]);
    expect(holderAtClose(nobody)).toBeNull();
    expect(plain(salesByWaiter(nobody))).toEqual({});
  });

  it('TM-2043: a tip added after the charge, stamped first, does not end the split', () => {
    const tipFirst = pay(9, 5, 0, ANA, { tip: 1500 });
    const bill = table([tipFirst, pay(1, 10, TOTAL, ANA)], [move(1, 20, ANA, BETO)]);
    expect(plain(salesByWaiter(bill))).toEqual({ [ANA]: TOTAL });
  });
});
