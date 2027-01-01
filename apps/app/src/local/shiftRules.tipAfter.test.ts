import type { Order, Payment, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID } from './fixtures.testing';
import { saleShiftId } from './shiftRules';

/**
 * TM-2043 (review round 1): a tip added after the charge (`amount` 0) is never the payment that
 * closed the bill, so it cannot carry the sale into the shift it was taken in. Parity with
 * `packages/pos-core/tests/test_tip_after_charge_2043.py`. Fixed clocks.
 */
const BASE = Date.parse('2026-12-01T20:00:00Z');
const at = (s: number) => new Date(BASE + s * 1000).toISOString();
const shift = (n: number, opened: number, closed: number | null) =>
  ({
    id: id(800 + n),
    location_id: LOCATION_ID,
    device_id: id(900),
    business_date: '2026-12-01',
    opened_at: at(opened),
    close: closed === null ? null : { at: at(closed) },
  }) as unknown as Shift;
const pay = (n: number, s: number, amount: number, tip: number, shiftId: string) =>
  ({
    id: id(6000 + n),
    check_id: id(1),
    shift_id: shiftId,
    method: 'card',
    amount,
    tip,
    created_at: at(s),
  }) as unknown as Payment;

describe('TM-2043 the sale shift of a bill with a tip added after', () => {
  it('a charge stamped after the close (a clock behind) still closes it, not the later tip', () => {
    const first = shift(1, 0, 90);
    const second = shift(2, 100, null);
    const bill = {
      location_id: LOCATION_ID,
      business_date: '2026-12-01',
      device_id: id(900),
      status: 'closed',
      closed_at: at(30),
      events: [{ id: id(7001), kind: 'closed', at: at(30), device_id: id(900) }],
      payments: [pay(1, 40, 21500, 0, first.id), pay(2, 120, 0, 2150, second.id)],
    } as unknown as Order;
    expect(saleShiftId(bill, [first, second])).toBe(first.id);
  });
});
