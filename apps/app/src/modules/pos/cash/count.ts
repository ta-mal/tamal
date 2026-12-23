import type { Centavos, DenominationCount } from '@tamal/api-client';
import { countedCash } from '@tamal/money';

/** Bills and coins of Mexican pesos, in centavos, biggest first. */
export const DENOMINATIONS: readonly number[] = [
  100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50,
];

/** What the cashier typed for each denomination: digits as text, empty for none. */
export type Counts = Readonly<Record<number, string>>;

/** The count as documents: every denomination that has a number (0 counts as counted). */
export function toCounted(counts: Counts): DenominationCount[] {
  return DENOMINATIONS.flatMap((denomination) => {
    const text = counts[denomination] ?? '';
    if (!/^\d+$/.test(text)) return [];
    return [{ denomination: denomination as Centavos, count: Number(text) }];
  });
}

/** The sum of the count, worked out by `@tamal/money`. */
export function countTotal(counts: Counts): number {
  return countedCash(toCounted(counts));
}

/** The count of a row after a tap on − or +: whole, from 0, at most 4 digits like the field. */
export function stepCount(text: string, delta: 1 | -1): string {
  // "−" on a row nobody typed in leaves it empty: an empty row is not a count of 0 (#175).
  if (delta < 0 && text === '') return '';
  const now = /^\d+$/.test(text) ? Number(text) : 0;
  return String(Math.min(9999, Math.max(0, now + delta)));
}

/** The denomination below this one (the pad moves there on its own), or null after the last. */
export function nextDenomination(denomination: number): number | null {
  const at = DENOMINATIONS.indexOf(denomination);
  return at < 0 ? null : (DENOMINATIONS[at + 1] ?? null);
}

/** What the close result says: a shortfall (red), a surplus (plain) or an exact count. */
export function differenceOf(difference: number): {
  kind: 'short' | 'over' | 'exact';
  amount: number;
} {
  if (difference < 0) return { kind: 'short', amount: -difference };
  return difference > 0 ? { kind: 'over', amount: difference } : { kind: 'exact', amount: 0 };
}
