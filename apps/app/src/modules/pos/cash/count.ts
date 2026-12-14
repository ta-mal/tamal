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
