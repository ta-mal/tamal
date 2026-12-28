import { centavos, type CashMovement, type Order, type Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, order, shiftOf } from './fixtures.testing';
import { expectedCashOf, revertedReceivedHere, shiftsById, tableCashOf } from './shiftRules';

/**
 * #1489, replaced by #1824 (proposed, "revertido-no-se-entrega"): a waiter's cash at the table
 * reversed on ANOTHER register. Pedro's cash is charged into shift A (register 1). The register a
 * reversal is tapped on moves no money: cash no receipt covers went back from Pedro's hand (his no
 * more, out of no drawer); cash a drawer received is given back by that drawer. The server's
 * `table_cash` and `shifts.reverted_received_here`; the shared corte vectors prove both sides
 * agree on the corte. Floats are 10.00.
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

/** B's receipt of Pedro's cash charged into A (#1511), covering `payments`. */
function receivedInB(amount: number, payments: string[]): CashMovement {
  return {
    id: id(700),
    shift_id: B.id,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: PEDRO,
    from_shift_id: A.id,
    covers_payment_ids: payments,
    created_at: '2026-12-13T18:00:30Z',
    created_by: CASHIER,
    device_id: REGISTER_2,
  };
}

const pendingIn = (shift: typeof A, orders: Order[], moves: CashMovement[] = []): number =>
  tableCashOf(shift, orders, moves, known, []).hands.find((h) => h.staffId === PEDRO)?.pending ?? 0;
const expected = (shift: typeof A, orders: Order[], moves: CashMovement[] = []): number =>
  expectedCashOf(shift, orders, moves, known, []);

describe('a waiter’s cash reversed on another register (#1489, #1824)', () => {
  it('register 2’s reversal before Recibir moves no drawer’s money and nothing is owed', () => {
    const orders = [sale(1, 10000, 40)];
    expect(pendingIn(A, orders)).toBe(0);
    expect(expected(A, orders)).toBe(1000);
    expect(expected(B, orders)).toBe(1000);
  });

  it('one undone by herself, on her phone or on the register: the same', () => {
    const orders = [
      sale(1, 10000, 40, REGISTER_2, PEDRO),
      sale(2, 5000, 41, id(903)),
      sale(3, 2000, 42, REGISTER_1),
      sale(4, 3000),
    ];
    expect(pendingIn(A, orders)).toBe(3000);
    expect(expected(A, orders)).toBe(1000);
    expect(expected(B, orders)).toBe(1000);
  });

  it('cash B received and that was reversed since is B’s to give back, wherever reversed', () => {
    const got = [receivedInB(10000, [id(601)])];
    for (const device of [REGISTER_1, REGISTER_2, id(903)]) {
      const orders = [sale(1, 10000, 40, device)];
      expect(revertedReceivedHere(B, orders, got, known, []).map((p) => p.id)).toEqual([id(601)]);
      expect(expected(B, orders, got)).toBe(1000); // 10.00 + 100.00 received - 100.00 given back
      expect(pendingIn(A, orders, got)).toBe(0);
      expect(expected(A, orders, got)).toBe(1000);
    }
    // live, it stays in B's count
    expect(expected(B, [sale(1, 10000)], got)).toBe(11000);
  });
});
