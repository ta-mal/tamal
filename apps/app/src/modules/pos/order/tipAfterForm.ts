import type { Order, Payment } from '@tamal/api-client';
import { isBigTipAfter, tipRoom, type TipAfterMethod } from '../../../local/tipAfterDocs';
import { tipOf } from '../pay/draft';
import { parsePesos } from '../pay/pesos';

/**
 * #2043 (proposed): what the "Agregar propina" sheet reads from its taps, as a pure function so
 * the chips and the button agree with Cobrar's: a percent is of the BILL (the check's total, as
 * Cobrar's chips on a whole check), rounded half up once by `@tamal/money` (`tipOf`).
 */

/** The sheet's fields: no tip yet (''), a preset percent ('15'), or 'other' (typed in pesos). */
export interface TipAfterForm {
  choice: string;
  otherText: string;
  method: TipAfterMethod;
}

/** Cobrar's chips when the location set none (`settings.tip_presets_pct`, design 6.1). */
export const DEFAULT_TIP_PRESETS: readonly string[] = ['10', '15', '20'];

export type TipAfterProblem = 'pick' | 'over' | 'big' | 'no_shift';

export type TipAfterDraft =
  | { ok: true; tip: number }
  | { ok: false; problem: TipAfterProblem; tip: number | null; room?: number };

/** The method the sheet starts on: the payment's own when it is card or cash, else card. */
export function firstMethod(payment: Pick<Payment, 'method'>): TipAfterMethod {
  return payment.method === 'cash' ? 'cash' : 'card';
}

/** The tip the fields give, in centavos, or null when none is picked or the amount is not one. */
export function tipFrom(form: TipAfterForm, total: number): number | null {
  if (form.choice === '') return null;
  if (form.choice === 'other') {
    const typed = parsePesos(form.otherText);
    return typed === null || typed < 1 ? null : typed;
  }
  return tipOf(form.choice, total);
}

/** What the sheet may charge, or the first reason it may not (said under the chips). */
export function readTipAfter(
  form: TipAfterForm,
  order: Order,
  checkId: string,
  /** The person holds `pos.discount` (a big tip is theirs to allow). */
  mayAllowBigTip: boolean,
  /** False: no shift is open on this tablet; null: not read yet (taken as open). */
  shiftOpen: boolean | null,
): TipAfterDraft {
  const check = order.checks.find((each) => each.id === checkId);
  const tip = tipFrom(form, check?.totals.total ?? 0);
  if (shiftOpen === false) return { ok: false, problem: 'no_shift', tip };
  if (tip === null || tip < 1) return { ok: false, problem: 'pick', tip };
  const room = tipRoom(order, checkId);
  if (tip > room) return { ok: false, problem: 'over', tip, room };
  if (!mayAllowBigTip && isBigTipAfter(order, checkId, tip)) {
    return { ok: false, problem: 'big', tip };
  }
  return { ok: true, tip };
}

/**
 * A charge that runs once at a time: a second tap while the first is saving is ignored, so one
 * tap never adds the tip twice. Resolves with the first run's outcome.
 */
export function onceAtATime<A extends unknown[]>(
  run: (...args: A) => Promise<void>,
): (...args: A) => Promise<void> {
  let busy = false;
  return async (...args: A) => {
    if (busy) return;
    busy = true;
    try {
      await run(...args);
    } finally {
      busy = false;
    }
  };
}
