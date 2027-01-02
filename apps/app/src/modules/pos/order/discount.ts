import type { Centavos, DecimalString, Discount, Order, OrderLine } from '@tamal/api-client';
import { cappedSum, computeOrder, discountAmount } from '@tamal/money';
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
  /** #1744: a courtesy on this many of the dish's units ("¿Cuántos?"); starts at 1. */
  count?: number;
}

export type DiscountValue = Pick<DiscountCommandInput, 'kind' | 'percent' | 'amount' | 'qty'>;

export type DraftReading =
  { ok: true; value: DiscountValue } | { ok: false; why: 'empty' | 'invalid' | 'too_big' };

/** Percent points the contract carries: above 0, up to 100, 4 decimals at most. */
export function readPercent(text: string): string | null {
  const clean = text.trim();
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(clean)) return null;
  const value = Number(clean);
  return value > 0 && value <= 100 ? clean : null;
}

/**
 * What the draft says, or why it cannot be applied yet. `base` is what it would come off;
 * `units` the dish's whole units when it has 2 or more (#1744: a courtesy on fewer than all of
 * them carries how many; all of them is a plain courtesy, as before).
 */
export function readDraft(
  draft: DiscountDraft,
  base: number,
  units: number | null = null,
): DraftReading {
  if (draft.kind === 'courtesy') {
    const count = draft.count ?? 1;
    return units !== null && units > 1 && count < units
      ? { ok: true, value: { kind: 'courtesy', qty: count } }
      : { ok: true, value: { kind: 'courtesy' } };
  }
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
export function previewOff(base: number, value: DiscountValue, qty?: DecimalString): number {
  return discountAmount(base as Centavos, stubOf(value), qty);
}

/**
 * TM-2277: what one Descuento takes off several dishes together, each counted as its own sheet
 * would (the percent of its price, or all of it for a courtesy). Only for showing.
 */
export function linesOff(
  lines: readonly Pick<OrderLine, 'amounts' | 'qty'>[],
  value: DiscountValue,
): number {
  return cappedSum(
    lines.map((line) => previewOff(line.amounts.gross, value, line.qty) as Centavos),
  );
}

/** The discount `value` would be, with placeholders for who, when and why (preview only). */
function stubOf(value: DiscountValue): Discount {
  const stub = { reason_code: 'x', at: '2000-01-01T00:00:00Z', by: 'x' };
  const discount =
    value.kind === 'percent'
      ? { kind: 'percent', percent: value.percent, ...stub }
      : value.kind === 'amount'
        ? { kind: 'amount', amount: value.amount, ...stub }
        : { kind: 'courtesy', ...(value.qty === undefined ? {} : { qty: value.qty }), ...stub };
  return discount as unknown as Discount;
}

/**
 * #1744: what the table's bill would come to with `value` on the dish `lineId`, as the totals
 * engine counts it (the order discount shared again, rounded once). Only for showing; null when
 * the order cannot be counted (it stops at the cap or was changed elsewhere).
 */
export function totalWith(order: Order, lineId: string, value: DiscountValue): number | null {
  try {
    const lines = (order.lines ?? []).map((l) =>
      l.id === lineId ? { ...l, discount: stubOf(value) } : l,
    );
    return computeOrder({ ...order, lines }).totals.total;
  } catch {
    return null;
  }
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
          (line.amounts.gross -
            discountAmount(line.amounts.gross, line.discount, line.qty)) as Centavos,
      ),
  );
}

/**
 * How a discount reads in one tag: "10 %", "$50.00 menos", "Cortesía", or "1 cortesía" for a
 * courtesy on some of the dish's units (#1744: `units`, from `courtesyUnitsOf`).
 */
export function tagOf(
  discount: Pick<Discount, 'kind' | 'percent' | 'amount'>,
  say: {
    percent: (p: string) => string;
    amount: (a: string) => string;
    courtesy: string;
    courtesyUnits?: (count: number) => string;
  },
  money: (centavos: number) => string,
  units: number | null = null,
): string {
  if (discount.kind === 'courtesy') {
    return units !== null && say.courtesyUnits ? say.courtesyUnits(units) : say.courtesy;
  }
  if (discount.kind === 'percent') return say.percent(String(Number(discount.percent)));
  return say.amount(money(discount.amount ?? 0));
}
