import type { Centavos, Discount, Order, OrderLine } from '@tamal/api-client';
import { cappedSum, discountAmount } from '@tamal/money';
import type { DiscountCommandInput } from '../../../local/orderStore';
import { parsePesos } from '../pay/pesos';
import { counts } from './lines';

/** What the person typed or tapped on the discount sheet. */
export interface DiscountDraft {
  kind: 'percent' | 'amount' | 'courtesy';
  /** Percent points as typed: "10", "12.5". */
  percent: string;
  /** Pesos as typed: "50", "50.00". */
  pesos: string;
}

export type DiscountValue = Pick<DiscountCommandInput, 'kind' | 'percent' | 'amount'>;

export type DraftReading =
  { ok: true; value: DiscountValue } | { ok: false; why: 'empty' | 'invalid' | 'too_big' };

/** Percent points the contract carries: above 0, up to 100, 4 decimals at most. */
export function readPercent(text: string): string | null {
  const clean = text.trim();
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(clean)) return null;
  const value = Number(clean);
  return value > 0 && value <= 100 ? clean : null;
}

/** What the draft says, or why it cannot be applied yet. `base` is what it would come off. */
export function readDraft(draft: DiscountDraft, base: number): DraftReading {
  if (draft.kind === 'courtesy') return { ok: true, value: { kind: 'courtesy' } };
  if (draft.kind === 'percent') {
    if (draft.percent.trim() === '') return { ok: false, why: 'empty' };
    const percent = readPercent(draft.percent);
    return percent === null
      ? { ok: false, why: 'invalid' }
      : { ok: true, value: { kind: 'percent', percent } };
  }
  if (draft.pesos.trim() === '') return { ok: false, why: 'empty' };
  const amount = parsePesos(draft.pesos);
  if (amount === null || amount < 1) return { ok: false, why: 'invalid' };
  return amount > base
    ? { ok: false, why: 'too_big' }
    : { ok: true, value: { kind: 'amount', amount } };
}

/**
 * What a discount would take off `base`, as the totals engine counts it (rounded once, never
 * more than the base). Only for showing before it is applied.
 */
export function previewOff(base: number, value: DiscountValue): number {
  const stub = { reason_code: 'x', at: '2000-01-01T00:00:00Z', by: 'x' };
  const discount =
    value.kind === 'percent'
      ? { kind: 'percent', percent: value.percent, ...stub }
      : value.kind === 'amount'
        ? { kind: 'amount', amount: value.amount, ...stub }
        : { kind: 'courtesy', ...stub };
  return discountAmount(base as Centavos, discount as unknown as Discount);
}

/**
 * What an order discount comes off: the dishes that count, each after its own discount. Not
 * `totals.total`, which is already net of the order's own discount.
 *
 * #981: lines that each fit but together pass the money cap (stored and flagged, never refused)
 * give a base that stops at the cap, like the server's sums: it reads "at least this much", so
 * the sheet still opens instead of throwing.
 */
export function orderBase(order: Order): number {
  return cappedSum(
    (order.lines ?? [])
      .filter(counts)
      .map(
        (line: OrderLine) =>
          (line.amounts.gross - discountAmount(line.amounts.gross, line.discount)) as Centavos,
      ),
  );
}

/** How a discount reads in one tag: "10 %", "$50.00 menos", "Cortesía". */
export function tagOf(
  discount: Pick<Discount, 'kind' | 'percent' | 'amount'>,
  say: { percent: (p: string) => string; amount: (a: string) => string; courtesy: string },
  money: (centavos: number) => string,
): string {
  if (discount.kind === 'courtesy') return say.courtesy;
  if (discount.kind === 'percent') return say.percent(String(Number(discount.percent)));
  return say.amount(money(discount.amount ?? 0));
}
