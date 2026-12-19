const PESO = 100;
/** Round steps (pesos) and the Mexican bills, all above what is charged. */
const STEPS = [50, 100].map((pesos) => pesos * PESO);
const BILLS = [200, 500, 1000].map((pesos) => pesos * PESO);
const BIG_STEPS = [500, 1000].map((pesos) => pesos * PESO);

/**
 * Quick-cash buttons built from what is charged (#1136): the next round amounts above it, then
 * the bills, three in all, in centavos, ascending. "Exacto" is its own button, so the exact
 * amount is never in the list. Whole centavos only: no floats.
 */
export function quickCash(charged: number): number[] {
  if (!Number.isInteger(charged) || charged <= 0) return [];
  const above = (step: number) => (Math.floor(charged / step) + 1) * step;
  const found = new Set<number>([
    ...STEPS.map(above),
    ...BILLS.filter((bill) => bill > charged),
    ...BIG_STEPS.map(above),
  ]);
  return [...found].sort((a, b) => a - b).slice(0, 3);
}
