/**
 * Why a change to a document was refused on the device.
 *
 * Two kinds, told apart by `code`:
 * - A rule of the restaurant the person at the screen can do something about (`item_unavailable`,
 *   `order_has_due`, `no_open_shift`...). A screen shows its own text for the code.
 * - `invalid`: the caller handed over something the contract refuses (a blank reason code, a
 *   quantity of 0, an id that is not in the order). That is a bug in the app, to report, not
 *   something to show a waiter. A `MoneyError` from `@tamal/money` is the same kind.
 *
 * Nothing is written when one is thrown.
 */
export type PosErrorCode =
  /** A bug in the caller: the input breaks the contract. */
  | 'invalid'
  | 'not_found'
  /** The order is closed or cancelled: reopen it first. */
  | 'order_not_open'
  /** Reopening needs a closed or a cancelled order. */
  | 'order_is_open'
  | 'order_has_due'
  | 'order_has_payments'
  /** The dish is archived or sold out. */
  | 'item_unavailable'
  /** A required modifier is missing, or more were taken than the group allows. */
  | 'modifiers_required'
  | 'modifiers_too_many'
  | 'modifier_unavailable'
  /** Set-once facts: a line that was already sent or voided, a payment already reversed. */
  | 'line_sent'
  | 'line_voided'
  | 'payment_reversed'
  /** A payment above what the check still owes, or cash handed over that does not cover it. */
  | 'amount_over_due'
  | 'tendered_too_low'
  /** A check that a payment or an invoice points at cannot leave the split. */
  | 'check_in_use'
  | 'no_open_shift'
  | 'shift_already_open'
  | 'shift_closed'
  /** The device has no identity yet (it was never paired) or no snapshot to sell from. */
  | 'device_not_ready'
  /** The server's copy and the device's could not be merged on the device. */
  | 'merge_failed';

export class PosError extends Error {
  override readonly name = 'PosError';
  readonly code: PosErrorCode;

  constructor(code: PosErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function isPosError(value: unknown): value is PosError {
  return value instanceof PosError;
}
