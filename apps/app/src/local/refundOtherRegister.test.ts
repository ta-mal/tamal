import { centavos, type Order, type Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, order, shiftOf } from './fixtures.testing';
import { expectedCashOf, refundShift, shiftsById, tableCashOf } from './shiftRules';

/**
 * #1489 (proposed, recommended default): a waiter's cash at the table refunded on ANOTHER register.
 * Pedro's cash is charged into shift A (register 1); before "Recibir" the cashier of register 2
 * (shift B, open) refunds it from her drawer: it comes out of B's expected cash, never A's, and
 * Pedro still has it to hand over in A. The server's `refund_drawer` and `shifts.refunds_paid_by`;
 * the shared corte vectors prove both sides agree on the corte. Floats are 10.00.
 */
const REGISTER_1 = id(900);
const REGISTER_2 = id(902);
const A = shiftOf(1, { opened_at: '2026-12-13T18:00:00Z' });
const B = shiftOf(2, { device_id: REGISTER_2, opened_at: '2026-12-13T18:00:05Z' });
const PEDRO = id(302);
const CASHIER = id(300);
const known = shiftsById([A, B]);

/** Pedro's cash in A, reversed at `second` on `device` by `by` (left out: live). */
function sale(n: number, amount: number, second?: number, device = REGISTER_2, by = CASHIER) {
  const pay: Payment = {
    id: id(600 + n),
    check_id: id(500),
    shift_id: A.id,
    method: 'cash',
    amount: centavos(amount),
    tip: centavos(0),
    at_table: true,
    created_at: '2026-12-13T18:00:10Z',
    created_by: PEDRO,
    device_id: id(901),
    reversal:
      second === undefined
        ? null
        : {
            at: `2026-12-13T18:00:${String(second).padStart(2, '0')}Z`,
            by,
            reason_code: 'charged_wrong',
            note: null,
            device_id: device,
          },
  };
  return { ...order(800 + n, 'closed'), payments: [pay] } as Order;
}

const pendingIn = (shift: typeof A, orders: Order[]): number =>
  tableCashOf(shift, orders, [], known, []).hands.find((h) => h.staffId === PEDRO)?.pending ?? 0;
const expected = (shift: typeof A, orders: Order[]): number =>
  expectedCashOf(shift, orders, [], known, []);

describe('a waiter’s cash refunded on another register (#1489)', () => {
  it('register 2’s refund before Recibir is its drawer’s; she still owes what she took', () => {
    const orders = [sale(1, 10000, 40)];
    expect(pendingIn(A, orders)).toBe(10000);
    expect(expected(A, orders)).toBe(1000); // Pedro's cash was never in A's drawer
    expect(expected(B, orders)).toBe(1000 - 10000); // B paid the refund
  });

  it('one undone by herself there, or before register 2’s shift opened, she gave back', () => {
    const orders = [sale(1, 10000, 40, REGISTER_2, PEDRO), sale(2, 5000, 3), sale(3, 2000, 41)];
    expect(pendingIn(A, orders)).toBe(2000);
    expect(expected(B, orders)).toBe(1000 - 2000);
  });

  it('names the shift open on the register the reversal was made on, never the drawer’s own', () => {
    const first = (o: Order): Payment => {
      const [pay] = o.payments ?? [];
      if (pay === undefined) throw new Error('no payment');
      return pay;
    };
    expect(refundShift(first(sale(1, 10000, 40)), A, known)).toBe(B.id);
    expect(refundShift(first(sale(2, 5000, 40, REGISTER_1)), A, known)).toBeNull();
  });
});
