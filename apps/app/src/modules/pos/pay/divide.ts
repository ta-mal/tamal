import type { Centavos } from '@tamal/api-client';
import { splitEvenly } from '@tamal/money';

/** The "Entre N" chips of Dividir el pago (design 6.1). */
export const DIVIDE_PARTS: readonly number[] = [2, 3, 4];

/**
 * What the first of `parts` equal payments is, in centavos: the division is `splitEvenly`'s, so
 * the extra centavo goes to the first part and the parts always add up to what is due.
 */
export function firstShare(due: number, parts: number): number {
  if (due < 1) return 0;
  return splitEvenly(due as Centavos, parts)[0] ?? 0;
}
