import { usdValue } from '@tamal/money';
import {
  type CheckDue,
  type Draft,
  type Form,
  type Problem,
  readDraft,
  switchMethod,
} from './draft';

/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 section 6.1): Cobrar's "Dólares".
 * A dollar payment is cash with `usd: {amount, rate}`; its `tendered` is the dollars' peso value
 * (`usdValue`: US cents x rate, rounded once, half up); the change is always in pesos.
 */

/** The US bills Cobrar may offer, in US cents. */
const US_BILLS = [500, 1000, 2000, 5000, 10000];

/** "Dólares" tapped: cash in dollars, its tip as cash's; any other method drops it. */
export function pickDollars(form: Form): Form {
  const rest = switchMethod(form, 'cash');
  return { ...rest, dollars: true, usdText: rest.usdText ?? '' };
}

/** Another method than "Dólares" tapped: the dollars and what was typed of them go. */
export function withoutDollars(form: Form): Form {
  if (form.dollars === undefined && form.usdText === undefined) return form;
  const rest = { ...form };
  delete rest.dollars;
  delete rest.usdText;
  return rest;
}

/** The bills whose peso value covers `charged` (centavos), smallest first, at most three. */
export function usdBills(charged: number, rate: string): number[] {
  return US_BILLS.filter((bill) => usdValue(bill, rate) >= charged).slice(0, 3);
}

/**
 * Dollars typed, as whole US cents. Read as text, never as a float: "0.29" is 29. At most 7
 * digits of dollars and 2 of cents; anything else is not an amount (null).
 */
export function parseUsd(text: string): number | null {
  const clean = text.trim().replace(/^US\$/i, '').replace(/^\$/, '');
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(clean);
  if (match === null) return null;
  const digits = (match[1] ?? '').replace(/,/g, '');
  if (digits.length > 7) return null;
  return Number(digits) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

/** What a tablet's settings say of the dollar rate (`PosSettings.dollar_rate`). */
export interface DollarSettings {
  dollar_rate?: { business_date: string; rate?: string | null } | null;
}

/**
 * The rate Cobrar offers "Dólares" at: the location's for the order's business date, while set
 * (contract: `PosSettings.dollar_rate`). Null: no rate, turned off, or another day's.
 */
export function dollarRateOn(settings: DollarSettings | null, businessDate: string): string | null {
  const day = settings?.dollar_rate;
  if (day?.business_date !== businessDate) return null;
  return day.rate ?? null;
}

/** A dollar draft: the peso draft with the dollars' worth and whether they pay only part. */
export type DollarDraft =
  | (Extract<Draft, { ok: true }> & { worth: number; partial: boolean })
  | { ok: false; problem: Problem | 'usd_bad'; missing?: number };

/**
 * The payment the dollar form means. Dollars worth what is charged or more: the payment as
 * typed, with the change in pesos. Worth less: they pay that much (the bill first, then the tip;
 * no change) and the rest stays due. Always `amount + tip + change = tendered`.
 */
export function readDollarDraft(form: Form, check: CheckDue, rate: string): DollarDraft {
  const base = readDraft({ ...form, method: 'cash', tenderedText: '' }, check);
  if (!base.ok) return base;
  const usd = parseUsd(form.usdText ?? '');
  if (usd === null || usd < 1) return { ok: false, problem: 'usd_bad' };
  const worth = usdValue(usd, rate);
  const { amount, tip } = base.input;
  const tender = { usd: { amount: usd, rate }, tendered: worth };
  if (worth >= base.charged) {
    return {
      ok: true,
      input: { method: 'cash', amount, tip, ...tender },
      charged: base.charged,
      change: worth - base.charged,
      worth,
      partial: false,
    };
  }
  if (worth < 1) return { ok: false, problem: 'usd_bad' };
  const paid = Math.min(worth, amount);
  return {
    ok: true,
    input: { method: 'cash', amount: paid, tip: worth - paid, ...tender },
    charged: worth,
    change: 0,
    worth,
    partial: true,
  };
}
