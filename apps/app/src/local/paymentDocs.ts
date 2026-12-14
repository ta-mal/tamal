import type { Centavos, Order, Payment } from '@tamal/api-client';
import { changeDue, MoneyError } from '@tamal/money';
import { type Actor, instantOf, PosError, saved, textOrNull, uuidv7 } from './orderDocs';

/**
 * Taking a payment, as a pure function like the rest of `orderDocs.ts`: the order as it is, what
 * the cashier typed, who and when; the order as it becomes (contract section 5.3).
 *
 * A payment is added and never rewritten (a mistake is a reversal, a later ticket). Every
 * amount is a whole number of centavos the person typed: nothing here multiplies, divides or
 * rounds. What the order owes and has paid comes back from `@tamal/money` (`saved` computes
 * every total again), the change from `changeDue`.
 */

/** What a tablet takes today; the contract also has `voucher`, which no screen offers yet. */
export type TakenMethod = 'cash' | 'card' | 'transfer' | 'other';

export interface PaymentInput {
  checkId: string;
  method: TakenMethod;
  /** Applied to the check, without tip: whole centavos, from 1. */
  amount: number;
  /** Whole centavos, from 0. Kept apart from the sale. */
  tip: number;
  /** Cash only: what the customer handed over. */
  tendered?: number | undefined;
  /** Card only: the last digits or the terminal's reference (`cardReference`). */
  reference?: string | null | undefined;
}

const REFERENCE_MAX = 20;

/**
 * What a card payment keeps from the terminal's slip: the last digits or an approval code, so
 * letters, digits, spaces and hyphens, never a card number (13 digits or more are refused: the
 * tablet and the server must not hold one). Null when it is none or not one of those.
 */
export function cardReference(text: string | null | undefined): string | null {
  const clean = (text ?? '').trim();
  if (clean === '' || clean.length > REFERENCE_MAX) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(clean)) return null;
  if (clean.replace(/\D/g, '').length >= 13) return null;
  return clean;
}

const TRANSFER_REFERENCE_MAX = 30;

/**
 * What a transfer keeps: its tracking key (clave de rastreo): letters, digits, spaces and
 * hyphens, at most 30. A string of only digits, 16 or more, is refused: it could be a card number
 * or a CLABE (account number), which the tablet and the server must not hold.
 */
export function transferReference(text: string | null | undefined): string | null {
  const clean = (text ?? '').trim();
  if (clean === '' || clean.length > TRANSFER_REFERENCE_MAX) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(clean)) return null;
  if (/^\d+$/.test(clean.replace(/[ -]/g, '')) && clean.replace(/[ -]/g, '').length >= 16) {
    return null;
  }
  return clean;
}

/**
 * What an "other" payment keeps: a few words that say what it was ("Vale 123"). Letters (with
 * accents), digits, spaces, hyphens and dots, at most 30, and never 13 digits or more.
 */
export function otherReference(text: string | null | undefined): string | null {
  const clean = (text ?? '').trim();
  if (clean === '' || clean.length > TRANSFER_REFERENCE_MAX) return null;
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .-]*$/u.test(clean)) return null;
  if (clean.replace(/\D/g, '').length >= 13) return null;
  return clean;
}

/** The reference a method keeps, or null when the text is not allowed for it (cash has none). */
export function referenceFor(method: TakenMethod, text: string | null | undefined): string | null {
  if (method === 'card') return cardReference(text);
  if (method === 'transfer') return transferReference(text);
  if (method === 'other') return otherReference(text);
  return null;
}

function whole(value: number, min: number): boolean {
  return Number.isSafeInteger(value) && value >= min;
}

/** The order with one more payment on a check, or a `PosError` that says what to fix. */
export function addPayment(
  order: Order,
  input: PaymentInput,
  actor: Actor,
  shiftId: string,
): Order {
  if (order.status !== 'open') {
    throw new PosError('order_not_open', `order ${order.folio} is ${order.status}`);
  }
  const check = order.checks.find((each) => each.id === input.checkId && each.in_split !== false);
  if (check === undefined) {
    throw new PosError('check_not_found', `check ${input.checkId} is not in the order`);
  }
  if (!whole(input.amount, 1)) throw new PosError('amount_invalid', 'the amount is not centavos');
  if (!whole(input.tip, 0)) throw new PosError('tip_invalid', 'the tip is not centavos');
  // TODO: #858 a tip above the limit needs a manager's PIN.
  // A tip is typed by hand and a card terminal never sees it: all the tips of a check together
  // are at most 100 % of it. The cap is the check's, not this payment's (the last small payment
  // of a table carries the table's tip), and counts the tips already on the check.
  // Compared as room left, not as a sum: a huge tip must not overflow into a `MoneyError` (#713).
  if (input.tip > 0 && input.tip > check.totals.total - check.totals.tip) {
    throw new PosError('tip_invalid', 'the tip is more than the check');
  }
  if (input.amount > check.totals.due) {
    throw new PosError('over_due', `${input.amount} is more than the ${check.totals.due} due`);
  }

  let tendered: number | null = null;
  let change: number | null = null;
  if (input.method === 'cash') {
    if (input.tendered === undefined || !whole(input.tendered, 1)) {
      throw new PosError('tendered_short', 'cash needs what the customer handed over');
    }
    try {
      change = changeDue({
        amount: input.amount as Centavos,
        tip: input.tip as Centavos,
        tendered: input.tendered as Centavos,
      });
    } catch (error) {
      if (error instanceof MoneyError) {
        throw new PosError('tendered_short', 'the cash does not cover the amount and the tip');
      }
      throw error;
    }
    tendered = input.tendered;
  }

  let reference: string | null = null;
  if (input.method !== 'cash') {
    reference = referenceFor(input.method, input.reference);
    if (reference === null) {
      const code =
        input.method === 'card' ? 'reference_invalid' : `${input.method}_reference_invalid`;
      throw new PosError(code, `a ${input.method} payment needs its reference`);
    }
  }

  const at = instantOf(actor.now);
  const payment = {
    id: uuidv7(actor.now),
    check_id: check.id,
    shift_id: shiftId,
    method: input.method,
    amount: input.amount as Centavos,
    tip: input.tip as Centavos,
    tendered: tendered as Centavos | null,
    change: change as Centavos | null,
    reference,
    created_at: at,
    created_by: actor.by,
    device_id: actor.deviceId,
    reversal: null,
  } as Payment;
  return saved(order, at, { payments: [...(order.payments ?? []), payment] });
}

/** What reversing a payment records: why, who allowed it (`pos.void`) and the proof of that PIN. */
export interface ReversalInput {
  reasonCode: string;
  note?: string | null;
  authorizedBy: string;
  authorizationProof: string;
}

/**
 * The order with one payment reversed (contract 5.1: a reversal is set once and the payment
 * stays). The check owes the money again; the order must be open, so a closed one is reopened
 * first. The proof is made by the caller for exactly this payment (`reversal`, contract 5.7).
 */
export function reversePayment(
  order: Order,
  paymentId: string,
  input: ReversalInput,
  actor: Actor,
): Order {
  if (order.status !== 'open') {
    throw new PosError('order_not_open', `order ${order.folio} is ${order.status}`);
  }
  const payment = (order.payments ?? []).find((p) => p.id === paymentId);
  if (payment === undefined) {
    throw new PosError('payment_not_found', `payment ${paymentId} is not on the order`);
  }
  if (payment.reversal != null) {
    throw new PosError('already_reversed', `payment ${paymentId} is already reversed`);
  }
  if (input.authorizedBy === '' || input.authorizationProof === '') {
    throw new PosError(
      'authorization_needed',
      'authorization needed: a manager must allow this reversal with their PIN',
    );
  }
  if (input.reasonCode === '') throw new PosError('reason_needed', 'a reversal needs a reason');
  const at = instantOf(actor.now);
  const reversed: Payment = {
    ...payment,
    reversal: {
      at,
      by: actor.by,
      authorized_by: input.authorizedBy,
      authorization_proof: input.authorizationProof,
      reason_code: input.reasonCode,
      note: textOrNull(input.note),
    },
  };
  return saved(order, at, {
    payments: (order.payments ?? []).map((p) => (p.id === paymentId ? reversed : p)),
  });
}
