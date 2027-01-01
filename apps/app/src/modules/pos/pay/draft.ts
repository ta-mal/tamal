import type { Centavos, DecimalString } from '@tamal/api-client';
import {
  cappedSum,
  cashDifference,
  changeDue,
  MONEY_LIMITS,
  sumCentavos,
  tipSuggestions,
} from '@tamal/money';
import {
  isBlank,
  type PaymentInput,
  referenceFor,
  type TakenMethod,
} from '../../../local/paymentDocs';
import { deliveryAppOf } from '../../../local/deliveryApps';
import { parsePesos } from './pesos';

/** The payment sheet's fields, as typed. */
export interface Form {
  method: TakenMethod;
  amountText: string;
  /** 'none', a preset's percent (`'15'`), or 'other' (the amount in `tipText`). */
  tip: string;
  tipText: string;
  /** Cash handed over; blank means exactly what is charged. */
  tenderedText: string;
  reference: string;
  /** #1399: the card terminal picked ('' none); only read for a card, when two or more are in use. */
  terminalId?: string;
  /** #1610: the tip picked on each other method, kept for when the cashier goes back to it. */
  tipsByMethod?: Partial<Record<TakenMethod, { tip: string; tipText: string }>>;
  /**
   * #1888: the delivery app picked as the method ("Rappi"): an "Otro" payment whose `reference`
   * names the app, with no field to fill. Left out on any other method.
   */
  app?: string;
  /**
   * TM-2105 (proposed): "Dólares" picked: a cash payment in US dollars (`method` stays cash),
   * with the dollars typed in `usdText` (`dollars.ts`). Left out on any other method.
   */
  dollars?: true;
  usdText?: string;
}

/**
 * #1610 (proposed, recommended default, waiter loop r12): another method tapped. A tip belongs to
 * the method it was picked on: the new method shows its own (none until picked there), so a 15 %
 * picked for a card never rides silently into a cash chip, and going back to the card finds its
 * 15 % again. A reference belongs to its method too (a card's last digits are no transfer key).
 */
export function switchMethod(form: Form, method: TakenMethod): Form {
  // #1888: "Otro" tapped while a delivery app was picked asks what it is again
  if (method === form.method && form.app === undefined) return form;
  const rest: Form = { ...form };
  delete rest.app;
  if (method === form.method) return { ...rest, reference: '' };
  const kept = { ...form.tipsByMethod, [form.method]: { tip: form.tip, tipText: form.tipText } };
  const own = kept[method] ?? { tip: 'none', tipText: '' };
  return { ...rest, method, reference: '', tip: own.tip, tipText: own.tipText, tipsByMethod: kept };
}

/**
 * #1888: a delivery app's payment carries no tip (the app pays none to the restaurant), also an
 * "Otro" typed by hand as the app (security review R2: the corte counts it as the app's). The
 * pay sheet shows no tip row then (skeptic review R3), so no tip is picked that is not charged.
 */
export function takesNoTip(form: Form): boolean {
  return (
    form.app !== undefined || (form.method === 'other' && deliveryAppOf(form.reference) !== null)
  );
}

/** The check being paid, as its own totals say. */
export interface CheckDue {
  /** The check's total: the most a tip may be. */
  total: number;
  due: number;
  /** The tips already on the check: with this one they stay within `total`. 0 when left out. */
  tipped?: number;
  /**
   * #2259: the amounts that are one guest's share ("Entre N" on what is due, or the share a split
   * already taken leaves next): a preset on one of them tips that share only. Empty when left out.
   */
  shares?: readonly number[];
}

export type Problem =
  | 'amount_bad'
  | 'amount_over'
  | 'tip_bad'
  | 'tip_over'
  | 'tendered_bad'
  | 'cash_short'
  | 'reference_bad'
  | 'terminal_missing'
  | 'terminals_loading';

export type Draft =
  | {
      ok: true;
      input: Omit<PaymentInput, 'checkId'>;
      /** Amount plus tip: what the customer pays. */
      charged: number;
      /** Cash only: what goes back to the customer. */
      change: number | null;
    }
  | { ok: false; problem: Problem; missing?: number };

/** That percent of `amount`, rounded half up once (`@tamal/money`, rule 16). */
export function tipOf(percent: string, amount: number): number {
  const [only] = tipSuggestions(amount as Centavos, [percent as DecimalString]);
  return only?.amount ?? 0;
}

/** Whether `amount` is one guest's share of the check (`CheckDue.shares`). */
export function isGuestShare(amount: number, check: CheckDue): boolean {
  return check.shares?.includes(amount) === true;
}

/**
 * #2259: the amounts that count as one guest's share, so a preset tips that share: the share chip
 * the cashier tapped ("Entre N", skeptic R1: an amount that merely equals one is no share), and
 * the share a remembered split offers, which the sheet shows as chosen (TM-2206; skeptic R2: the
 * tip follows what the sheet shows).
 */
// TODO: #2265 count a remembered share only when its payments were marked as shares.
// TODO: #2266 remember a split begun after a part payment, so its last guest tips her share.
export function guestShares(facts: {
  /** The share chip tapped in this sheet for this check, or null. */
  tapped: number | null;
  /** The next share of the split the payments show (`rememberedSplit`), or null. */
  remembered: number | null;
}): number[] {
  const shares: number[] = [];
  if (facts.tapped !== null) shares.push(facts.tapped);
  if (facts.remembered !== null) shares.push(facts.remembered);
  return shares;
}

/** #2259: whether a part of the check is paid already, so a preset is of the whole bill. */
export function partPaid(check: CheckDue): boolean {
  return check.due < check.total;
}

/**
 * #2259 ("propina-total", ERMO 2027-01-01): the tip a preset adds when `amount` is charged. Once
 * part of the check is paid, the percent is of the whole check's total, as the printed Cuenta says
 * it, minus the tips already taken on the check, never below 0: after $100.00 paid in cash on
 * $260.00, 15 % adds $39.00 to the rest. Rounded once (the percent of the total), then the tips
 * taken come off exactly. Before anything is paid, and for a guest's share, it is the percent of
 * what is charged now, as before: the whole bill gives the same, a share tips itself, and a first
 * part tipped at 15 % leaves the rest of the 15 % for the last part, so the percent is never added
 * twice (skeptic R2).
 */
export function presetTip(percent: string, amount: number, check: CheckDue): number {
  if (!partPaid(check) || isGuestShare(amount, check)) return tipOf(percent, amount);
  const left = cashDifference(
    tipOf(percent, check.total) as Centavos,
    (check.tipped ?? 0) as Centavos,
  );
  return left > 0 ? left : 0;
}

/** What the checks still owe together: dues of 0 or less are left out, and the sum stops at the cap. */
export function totalDue(dues: readonly number[]): number {
  return cappedSum(dues.filter((due) => due > 0) as Centavos[]);
}

/** What was typed, read as a payment of one check, or the first thing to fix. */
export function readDraft(
  form: Form,
  check: CheckDue,
  /** #1399: the card terminals in use on the order's business day (`terminalsInUse`). */
  terminals: readonly string[] | null = [],
): Draft {
  const amount = parsePesos(form.amountText);
  if (amount === null || amount < 1) return { ok: false, problem: 'amount_bad' };
  if (amount > check.due) return { ok: false, problem: 'amount_over' };

  let tip = 0;
  if (takesNoTip(form)) {
    tip = 0;
  } else if (form.tip === 'other') {
    const typed = form.tipText.trim() === '' ? 0 : parsePesos(form.tipText);
    if (typed === null) return { ok: false, problem: 'tip_bad' };
    tip = typed;
  } else if (form.tip !== 'none') {
    tip = presetTip(form.tip, amount, check);
  }
  // No tip is never over the cap, whatever the check's total has become since. A tip that would
  // take the tips past the money limit is over too (#999): refused here, never thrown.
  const tipped = check.tipped ?? 0;
  if (
    tip > 0 &&
    (tip > MONEY_LIMITS.maxCentavos - tipped ||
      cappedSum([tipped as Centavos, tip as Centavos]) > check.total)
  ) {
    return { ok: false, problem: 'tip_over' };
  }
  const charged = sumCentavos([amount as Centavos, tip as Centavos]);

  if (form.method !== 'cash') {
    const reference = referenceFor(form.method, form.reference);
    // D21: a card payment works with no reference; the corte lists it.
    if (reference === null && !(form.method === 'card' && isBlank(form.reference))) {
      return { ok: false, problem: 'reference_bad' };
    }
    // #1399: one terminal in use is the one, with no tap; two or more must be told; none, nothing.
    let terminalId: string | null = null;
    if (form.method === 'card') {
      // null: the terminals are not read yet; a card payment waits (a moment, never a refusal).
      if (terminals === null) return { ok: false, problem: 'terminals_loading' };
      if (terminals.length === 1) terminalId = terminals[0] ?? null;
      else if (terminals.length > 1) {
        if (form.terminalId === undefined || !terminals.includes(form.terminalId)) {
          return { ok: false, problem: 'terminal_missing' };
        }
        terminalId = form.terminalId;
      }
    }
    return {
      ok: true,
      input: {
        method: form.method,
        amount,
        tip,
        reference,
        ...(terminalId === null ? {} : { terminalId }),
      },
      charged,
      change: null,
    };
  }
  const typed = form.tenderedText.trim() === '' ? charged : parsePesos(form.tenderedText);
  if (typed === null) return { ok: false, problem: 'tendered_bad' };
  const gap = cashDifference(typed as Centavos, charged);
  if (gap < 0) {
    // What is missing: the difference the other way round, never a subtraction of our own.
    return {
      ok: false,
      problem: 'cash_short',
      missing: cashDifference(charged, typed as Centavos),
    };
  }
  const change = changeDue({
    amount: amount as Centavos,
    tip: tip as Centavos,
    tendered: typed as Centavos,
  });
  return {
    ok: true,
    input: { method: 'cash', amount, tip, tendered: typed },
    charged,
    change,
  };
}
