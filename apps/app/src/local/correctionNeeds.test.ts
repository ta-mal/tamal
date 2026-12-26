import { type CashMovement, centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { correctionIsManagers } from './correctionNeeds';
import { id } from './fixtures.testing';

/**
 * #1530: which receipts the tablet treats as a closed corte's, so correcting one asks a manager's
 * PIN first. The server's rule (`flags_of_cash_movement`, #1524 and #1527): a receipt of what a
 * closed shift left with a waiter, or of another shift's cash once that shift is closed.
 */
const HERE = id(800);
const OTHER = id(801);
const base: CashMovement = {
  id: id(700),
  shift_id: HERE,
  kind: 'cash_in',
  amount: centavos(3500),
  reason_code: 'waiter_hand_in',
  created_at: '2026-12-13T18:00:00Z',
  created_by: id(301),
  device_id: id(900),
};
const fromWaiter = { ...base, from_staff_id: id(300) };
const left = { ...fromWaiter, from_shift_id: OTHER };
const cross = { ...left, covers_payment_ids: [id(600)] };

describe('a correction that is a manager’s (#1530)', () => {
  it('a receipt of a closed shift’s left cash, whatever this tablet holds', () => {
    expect(correctionIsManagers(left, new Set([HERE, OTHER]))).toBe(true);
  });

  it('a receipt of another shift’s cash once that shift is not open here', () => {
    expect(correctionIsManagers(cross, new Set([HERE]))).toBe(true);
    // still open on this tablet: a cashier's, as the server holds it
    expect(correctionIsManagers(cross, new Set([HERE, OTHER]))).toBe(false);
  });

  it('the open shift’s own receipt and its other movements are not', () => {
    const open = new Set([HERE]);
    expect(correctionIsManagers(fromWaiter, open)).toBe(false);
    expect(correctionIsManagers(base, open)).toBe(false);
    expect(correctionIsManagers({ ...base, kind: 'cash_out' }, open)).toBe(false);
  });
});
