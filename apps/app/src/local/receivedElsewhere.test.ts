import { type CashMovement, centavos, type Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, shiftOf, T0 } from './fixtures.testing';
import { tableCash } from './handIn';

/**
 * #1522 (follow-up of #1511, "cualquier-turno", proposed): a waiter's cash charged into a shift
 * and received in another open shift's drawer. The corte says how much other drawers received
 * (`received_elsewhere`). The server's `tamal_pos_core.table_cash` (`WaiterCash.elsewhere`).
 */
const OLD = shiftOf(1);
const OTHER = id(2);
const ANA = id(302);

function paid(n: number, amount: number): Payment {
  return {
    id: id(600 + n),
    check_id: id(500),
    shift_id: OLD.id,
    method: 'cash',
    amount: centavos(amount),
    tip: centavos(0),
    at_table: true,
    created_at: T0,
    created_by: ANA,
    device_id: id(901),
    reversal: null,
  };
}

/** Another open shift's drawer receives Ana's cash charged into `OLD`. */
function away(n: number, amount: number, covers: string[]): CashMovement {
  return {
    id: id(700 + n),
    shift_id: OTHER,
    kind: 'cash_in',
    amount: centavos(amount),
    reason_code: 'waiter_hand_in',
    from_staff_id: ANA,
    from_shift_id: OLD.id,
    covers_payment_ids: covers,
    created_at: T0,
    created_by: id(300),
    device_id: id(900),
  };
}

describe('what other open shifts’ drawers received of her cash (#1522)', () => {
  it('the corte line says it, already out of what she owes', () => {
    const cash = tableCash(OLD, [paid(1, 13000)], [], [away(1, 13000, [id(601)])]);
    expect([cash.hands[0]?.elsewhere, cash.hands[0]?.pending]).toEqual([13000, 0]);
  });

  it('a receipt the server held received nothing elsewhere', () => {
    const held = { ...away(1, 13000, [id(601)]), flags: ['permission_missing' as const] };
    const cash = tableCash(OLD, [paid(1, 13000)], [], [held]);
    expect([cash.hands[0]?.elsewhere, cash.hands[0]?.pending]).toEqual([0, 13000]);
  });
});
