import type { Centavos, Order, Payment } from '@tamal/api-client';
import { changeDue, isBigTip, isUsdRate, MoneyError, usdValue } from '@tamal/money';
import { chargeableDue, leftoverChecks } from './leftoverChecks';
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
  /** Card only (#1399): the terminal it went through, when the branch has any in use. */
  terminalId?: string | null | undefined;
  /** The person holds `pos.discount`: a big tip (#858) is theirs to allow. */
  mayAllowBigTip?: boolean | undefined;
  /** A manager's PIN for a big tip: who, and the proof for this payment's id, `at` and tip. */
  tipApproval?: { authorizedBy: string; proof: string } | undefined;
  /** #1449: a waiter takes this cash at the table: it is hers to hand over (`at_table`). Cash only. */
  atTable?: boolean | undefined;
  /**
   * TM-2105 (proposed): cash paid in US dollars: the US cents received and the day's rate. Its
   * `tendered` is their peso value (`usdValue`), worked out here; the change is in pesos.
   */
  usd?: { amount: number; rate: string } | undefined;
  /** The payment's id and instant, when the caller must know them to make the proof. */
  fixed?: { id: string; at: string } | undefined;
}

/** Whether `input` makes the tips of its check a big tip (#858, contract `BIG_TIP_PCT`). */
export function isBigTipOn(order: Order, input: PaymentInput): boolean {
  const check = order.checks.find((each) => each.id === input.checkId);
  if (check === undefined || input.tip === 0) return false;
  try {
    return isBigTip((check.totals.tip + input.tip) as Centavos, check.totals.total);
  } catch (error) {
    if (error instanceof MoneyError) return true; // not carryable money: never silently small
    throw error;
  }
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

export const TRANSFER_REFERENCE_MAX = 30;
/** A SPEI tracking key is much longer; 4 only catches a slip of the finger (TM-1895). */
const TRANSFER_REFERENCE_MIN = 4;

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function clabeValid(digits: string): boolean {
  const weights = [3, 7, 1];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += (Number(digits[i]) * (weights[i % 3] ?? 0)) % 10;
  return (10 - (sum % 10)) % 10 === Number(digits[17]);
}

/**
 * True when the text holds a card number (13 to 19 digits that pass the Luhn check) or a CLABE
 * (18 digits with a right check digit) written as digits alone, joined across spaces and
 * hyphens, so "A 4242 4242 4242 4242" is found.
 */
function holdsAccountNumber(text: string): boolean {
  // Tokens that are only digits, next to each other, make one number ("4242 4242", "3782-822463").
  // A token with letters in it ("MBAN01002312140012") is a key's shape and is not tested: a Luhn
  // test of every slice of it would refuse about 1 key in 10 that really came in.
  // Any group of whole neighbouring digit tokens is tested (#867, as the server does), so a stray
  // number beside a card number ("99 4242 4242 4242 4242") does not hide it.
  let run: string[] = [];
  for (const token of [...text.split(/[ -]+/), '']) {
    if (/^\d+$/.test(token)) {
      run.push(token);
      continue;
    }
    for (let start = 0; start < run.length; start++) {
      let digits = '';
      for (let end = start; end < run.length; end++) {
        digits += run[end] ?? '';
        if (digits.length > 19) break;
        if (
          digits.length >= 13 &&
          (luhnValid(digits) || (digits.length === 18 && clabeValid(digits)))
        ) {
          return true;
        }
      }
    }
    run = [];
  }
  return false;
}

/**
 * What a transfer keeps: its tracking key (clave de rastreo): ASCII letters, digits, spaces and
 * hyphens (full-width forms are folded first, NFKC), at most 30. Refused: any text holding a card
 * number or a CLABE (`holdsAccountNumber`), which the tablet and the server must not hold. A key
 * of only digits, 16 or more, is kept when it is neither (numeric SPEI keys exist, #867).
 */
export function transferReference(text: string | null | undefined): string | null {
  const clean = (text ?? '').normalize('NFKC').trim();
  // TM-1895: at least 4 characters: one letter typed by mistake never closes the sale.
  if (clean.length < TRANSFER_REFERENCE_MIN || clean.length > TRANSFER_REFERENCE_MAX) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9 -]*$/.test(clean)) return null;
  if (holdsAccountNumber(clean)) return null;
  return clean;
}

/**
 * What an "other" payment keeps: a few words that say what it was ("Vale 123"). Letters (with
 * accents), digits, spaces, hyphens and dots, at most 30, and never 13 digits or more.
 */
export function otherReference(text: string | null | undefined): string | null {
  const clean = (text ?? '').normalize('NFKC').trim();
  if (clean === '' || clean.length > TRANSFER_REFERENCE_MAX) return null;
  // Letters of any script, but only ASCII digits (full-width ones were folded by NFKC).
  if (!/^[\p{L}0-9][\p{L}0-9 .-]*$/u.test(clean)) return null;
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

/** No reference typed: nothing, or only spaces. */
export function isBlank(text: string | null | undefined): boolean {
  return (text ?? '').trim() === '';
}

function whole(value: number, min: number): boolean {
  return Number.isSafeInteger(value) && value >= min;
}

/**
 * TM-2105: the dollars of a payment, or null when it is in pesos. Only cash; whole US cents from
 * 1 and a rate the contract carries (`isUsdRate`), else `usd_invalid`. Whether the rate is the
 * day's is the screen's to offer and the server's to flag (`dollar_rate_mismatch`), never refused.
 */
function usdTenderOf(input: PaymentInput): { amount: number; rate: string } | null {
  if (input.usd === undefined) return null;
  if (input.method !== 'cash') throw new PosError('usd_invalid', 'only cash is paid in dollars');
  if (!whole(input.usd.amount, 1) || !isUsdRate(input.usd.rate)) {
    throw new PosError('usd_invalid', 'the dollars are not whole US cents at a valid rate');
  }
  return { amount: input.usd.amount, rate: input.usd.rate };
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
  // #1054: a check of the split, or a dropped one that still owes (Cuenta anterior).
  const check = order.checks.find(
    (each) =>
      each.id === input.checkId &&
      (each.in_split !== false || leftoverChecks(order).includes(each)),
  );
  if (check === undefined || (check.in_split === false && check.totals.due <= 0)) {
    throw new PosError('check_not_found', `check ${input.checkId} is not in the order`);
  }
  if (!whole(input.amount, 1)) throw new PosError('amount_invalid', 'the amount is not centavos');
  if (!whole(input.tip, 0)) throw new PosError('tip_invalid', 'the tip is not centavos');
  // A tip is typed by hand and a card terminal never sees it: all the tips of a check together
  // are at most 100 % of it. The cap is the check's, not this payment's (the last small payment
  // of a table carries the table's tip), and counts the tips already on the check.
  // Compared as room left, not as a sum: a huge tip must not overflow into a `MoneyError` (#713).
  if (input.tip > 0 && input.tip > check.totals.total - check.totals.tip) {
    throw new PosError('tip_invalid', 'the tip is more than the check');
  }
  // #1054: what a dropped check already holds is taken off, so no guest pays it twice.
  const due = chargeableDue(order, check.id);
  if (input.amount > due) {
    throw new PosError('over_due', `${input.amount} is more than the ${due} due`);
  }
  // #858 (proposed): a tip over 30 % of the check needs a person who may discount, or a
  // manager's PIN. The server never refuses it: it stores it and flags `permission_missing`.
  const needsManager = isBigTipOn(order, input);
  if (needsManager && input.mayAllowBigTip !== true && input.tipApproval === undefined) {
    throw new PosError(
      'authorization_needed',
      'a tip this big needs a person who may allow it, or a manager PIN',
    );
  }

  let tendered: number | null = null;
  let change: number | null = null;
  const usd = usdTenderOf(input);
  if (input.method === 'cash') {
    if (usd !== null) input = { ...input, tendered: usdValue(usd.amount, usd.rate) };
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
    // D21: a card payment may have none (the corte lists it); a typed one still must be valid.
    if (reference === null && !(input.method === 'card' && isBlank(input.reference))) {
      const code =
        input.method === 'card' ? 'reference_invalid' : `${input.method}_reference_invalid`;
      throw new PosError(code, `a ${input.method} payment needs its reference`);
    }
  }

  const at = input.fixed?.at ?? instantOf(actor.now);
  const payment = {
    id: input.fixed?.id ?? uuidv7(actor.now),
    check_id: check.id,
    shift_id: shiftId,
    method: input.method,
    amount: input.amount as Centavos,
    tip: input.tip as Centavos,
    tip_approval:
      needsManager && input.tipApproval !== undefined
        ? {
            authorized_by: input.tipApproval.authorizedBy,
            authorization_proof: input.tipApproval.proof,
          }
        : null,
    tendered: tendered as Centavos | null,
    change: change as Centavos | null,
    reference,
    // #1399: only a card payment names a terminal; a payment with none has no such key.
    ...(input.method === 'card' && input.terminalId != null
      ? { terminal_id: input.terminalId }
      : {}),
    // #1449: set once with the payment; only a cash payment can be a waiter's to hand over
    ...(input.method === 'cash' && input.atTable === true ? { at_table: true } : {}),
    // TM-2105 (proposed): set once with the payment; a peso payment has no such key
    ...(usd === null ? {} : { usd }),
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
  // The guest's money is on the provider's side: only the server's refund (`qr_refund`, #880)
  // returns it. A reversal saved here would read the check as unpaid while the money stays.
  if (payment.method === 'qr') {
    throw new PosError('qr_refund_only', `payment ${paymentId} is a QR payment: refund it`);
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
      // #1485: where it was made, so a waiter's cash refunded on the register comes out of the
      // drawer; the server sets the same from the device that pushes it
      device_id: actor.deviceId,
    },
  };
  return saved(order, at, {
    payments: (order.payments ?? []).map((p) => (p.id === paymentId ? reversed : p)),
  });
}
