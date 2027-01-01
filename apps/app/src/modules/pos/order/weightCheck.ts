/**
 * TM-2102 (proposed, recommended default, waiter loop r115; design 08 section 5.2): weight is
 * the one number a waiter types freehand, and a missed decimal point is 100 times the money and
 * the meat. The sheet offers the usual weights as chips, and asks once before a weight or a line
 * that looks like a slip. The server flags the same lines (`weight_check`) for the manager and
 * never refuses them; these limits are its `WEIGHT_CHECK_KG` and `WEIGHT_CHECK_CENTAVOS`.
 */

/** The weights guests ask for most, in kilos as the field takes them. */
export const WEIGHT_CHIPS = ['0.25', '0.5', '0.75', '1'] as const;

/** Over this many grams (5 kg) the sheet asks. */
const CHECK_GRAMS = 5_000n;

/** Over this many centavos ($2,000.00) on the line the sheet asks. */
const CHECK_CENTAVOS = 200_000;

/**
 * Whether adding `kilos` (a decimal string, as `weightQty` gives it) that charge `centavos` asks
 * "¿Seguro?" first: over 5 kg, or over $2,000.00. Read as text, never as a float; finer than a
 * gram counts as over.
 */
export function asksToConfirm(kilos: string, centavos: number): boolean {
  if (centavos > CHECK_CENTAVOS) return true;
  const match = /^(\d*)(?:\.(\d*))?$/.exec(kilos.trim());
  if (match === null) return false;
  const part = match[2] ?? '';
  const grams = BigInt((match[1] ?? '') + part.slice(0, 3).padEnd(3, '0'));
  return grams > CHECK_GRAMS || (grams === CHECK_GRAMS && /[1-9]/.test(part.slice(3)));
}

/**
 * Whether the sheet's footer shows the "¿Seguro?" question. A note typed past 80 while the
 * question is up (TM-2271, `held`) brings the normal footer back, whose button says the note is
 * full, so "Agregar igual" can never add the dish and lose what overflowed.
 */
export function showsWeightQuestion(confirming: boolean, asked: boolean, held: boolean): boolean {
  return confirming && asked && !held;
}
