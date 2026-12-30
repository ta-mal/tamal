import type { Centavos } from '@tamal/api-client';
import { splitEvenly } from '@tamal/money';
import { parsePesos, pesosText } from './pesos';

/** The "Entre N" chips of Dividir el pago (design 6.1). */
export const DIVIDE_PARTS: readonly number[] = [2, 3, 4];

/**
 * #2206: the largest guest count that gets a chip of its own. "Entre 10" would read as "Entre 1"
 * on a narrow chip, and a party that size splits with Dividir cuenta.
 */
const MAX_GUEST_CHIP = 9;

/**
 * What the first of `parts` equal payments is, in centavos: the division is `splitEvenly`'s, so
 * the extra centavo goes to the first part and the parts always add up to what is due.
 */
export function firstShare(due: number, parts: number): number {
  if (due < 1) return 0;
  return splitEvenly(due as Centavos, parts)[0] ?? 0;
}

function guestParts(guests: number | null | undefined): number | null {
  return typeof guests === 'number' &&
    Number.isInteger(guests) &&
    guests >= 2 &&
    guests <= MAX_GUEST_CHIP
    ? guests
    : null;
}

/** #2206: the chips: 2, 3 and 4, and the table's guest count when it is another (up to 9). */
export function divideChips(guests: number | null | undefined): number[] {
  const own = guestParts(guests);
  return own === null || DIVIDE_PARTS.includes(own) ? [...DIVIDE_PARTS] : [...DIVIDE_PARTS, own];
}

/**
 * #2206: the chip marked (never chosen) on a check nobody has paid yet: the guest count. After a
 * payment the remembered split says who is left instead.
 */
export function suggestedParts(
  guests: number | null | undefined,
  paidCount: number,
): number | null {
  return paidCount === 0 ? guestParts(guests) : null;
}

/** The fields of a payment that say what it paid toward a check. */
export interface PaidFact {
  check_id: string;
  /** Without the tip. */
  amount: number;
  tip?: number;
  reversal?: unknown;
}

/** What the live payments of a check paid toward it, tips left out (a tip is no share). */
export function livePaid(payments: readonly PaidFact[], checkId: string): number[] {
  return payments
    .filter((each) => each.check_id === checkId && each.reversal == null)
    .map((each) => each.amount);
}

/** A split the payments already taken show: who is left and what the next one pays. */
export interface RememberedSplit {
  /** The divisor the first share was taken with: "de 3 personas". */
  parts: number;
  /** The guests still to pay: "Faltan 2". */
  left: number;
  /** What the next guest pays, in centavos. */
  next: number;
  /** Every share left is `next` ("c/u"); false when one still carries a leftover centavo. */
  even: boolean;
}

/** The shares the payments leave owed if `parts` equal shares were meant, else null. */
function sharesLeft(total: number, paid: readonly number[], parts: number): number[] | null {
  if (paid.length >= parts) return null;
  const shares = splitEvenly(total as Centavos, parts) as number[];
  if ((shares[shares.length - 1] ?? 0) < 1) return null;
  const owed = [...shares];
  for (const amount of paid) {
    const at = owed.indexOf(amount);
    if (at < 0) return null;
    owed.splice(at, 1);
  }
  return owed;
}

/**
 * #2206 ("dividir-sigue", proposed): the split a check's payments already show, derived from them
 * alone (no stored state), so it survives reopening the sheet, a reload and another tablet. The
 * payments must each be one share of `total` divided by the same N, in any order; the shares left
 * keep `splitEvenly`'s order (the bigger ones, with the leftover centavos, first) and must add up to
 * exactly `due`. Anything else (an amount typed that is no share, a bill that changed, two divisors
 * that fit with no guest count to choose) is null, and the sheet offers today's chips: never a wrong
 * amount. A typed amount that equals a share counts as that share (the payments cannot tell): the
 * shares left still add up to exactly what is due.
 */
export function rememberedSplit(facts: {
  total: number;
  due: number;
  paid: readonly number[];
  guests?: number | null | undefined;
}): RememberedSplit | null {
  const { total, due, paid } = facts;
  if (paid.length === 0 || total < 1 || due < 1) return null;
  const fits: { parts: number; owed: number[] }[] = [];
  for (const parts of divideChips(facts.guests)) {
    const owed = sharesLeft(total, paid, parts);
    if (owed === null) continue;
    if (owed.reduce((sum, each) => sum + each, 0) !== due) continue;
    fits.push({ parts, owed });
  }
  const guests = guestParts(facts.guests);
  const chosen = fits.length === 1 ? fits[0] : fits.find((each) => each.parts === guests);
  if (chosen === undefined) return null;
  const next = chosen.owed[0];
  if (next === undefined) return null;
  const even = chosen.owed.every((each) => each === next);
  return { parts: chosen.parts, left: chosen.owed.length, next, even };
}

/**
 * #2206: the amount the sheet keeps in step with what it would offer now (`target`: the remembered
 * share, else what is due). `filled` is what the sheet itself put in the amount and whether it was
 * a guest's share; an amount the cashier changed is never touched. A share only ever follows down
 * (to a smaller share or due): a dish added mid-split leaves $33.33 as a harmless part payment
 * instead of turning one guest's tap into the whole bill. Gives the new amount text, or null.
 */
export function followTarget(
  amountText: string,
  filled: { amount: number; share: boolean } | null,
  target: number,
): string | null {
  if (filled === null || filled.amount === target) return null;
  if (filled.share && target > filled.amount) return null;
  return parsePesos(amountText) === filled.amount ? pesosText(target) : null;
}

/** What the sheet filled in and whether it was a guest's share (`followTarget`). */
export interface Filled {
  amount: number;
  share: boolean;
}

/**
 * #2206: what the sheet counts as filled in once its offer changes to `target`. A share held back
 * from growing stays the filled amount, so a later drop below it (another tablet's payment) still
 * follows down. A share that followed down to the due stays a share, so a dish added later never
 * grows one guest's tap into the whole bill.
 */
export function nextFilled(filled: Filled | null, target: number, isShare: boolean): Filled {
  const wasShare = filled?.share === true;
  if (filled !== null && wasShare && target > filled.amount) return filled;
  return { amount: target, share: isShare || wasShare };
}

/** One step of the amount when the offer changes: the new amount text (null: leave it) and filled. */
export function followStep(
  amountText: string,
  filled: Filled | null,
  target: number,
  isShare: boolean,
): { amountText: string | null; filled: Filled } {
  return {
    amountText: followTarget(amountText, filled, target),
    filled: nextFilled(filled, target, isShare),
  };
}
