import type { CashMovement } from '@tamal/api-client';
import { isCrossReceipt } from './handIn';

/**
 * #1487: a receipt of the cash a closed shift's close left with a waiter (`from_shift_id`, names
 * no payment). The server's `is_left_receipt`.
 */
export function isLeftReceipt(m: CashMovement): boolean {
  return m.kind === 'cash_in' && m.from_shift_id != null && !isCrossReceipt(m);
}

/**
 * #1530 (proposed, recommended default): correcting `target` changes a closed corte, so it is a
 * manager's (`pos.reopen`), as the server holds it (`flags_of_cash_movement`, #1524 and #1527): a
 * receipt of what a closed shift left with a waiter, or a receipt of another shift's cash once
 * that shift is closed. The tablet asks the PIN before it saves; the server checks again. A shift
 * this tablet does not hold open (`openShiftIds`: closed, stale or unknown) counts as closed, so
 * in doubt the PIN is asked instead of a correction being held for a manager.
 */
export function correctionIsManagers(
  target: CashMovement,
  openShiftIds: ReadonlySet<string>,
): boolean {
  if (isLeftReceipt(target)) return true;
  return isCrossReceipt(target) && !openShiftIds.has(target.from_shift_id);
}
