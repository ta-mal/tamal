/**
 * Exact numbers for the money rules. Nothing here, or in `money.ts`, is ever a float.
 *
 * - A decimal string ("0.350", "34.1", "0.16") becomes an integer at a fixed scale: the
 *   quantity in millionths, the percentage and the rate in ten-thousandths. Those are the
 *   decimals the contract allows, so nothing is cut off; a string with more is refused.
 * - Every sum, product and division is done on `bigint`, which has no largest value.
 * - A centavo amount is a `number` only at the edges: checked to be a whole number within
 *   ±(2^53 - 1) when it comes in, and again when it goes out.
 */

/** What the rules cannot compute exactly, or the contract cannot carry. Never rounded away. */
export class MoneyError extends Error {
  override readonly name = 'MoneyError';
}

/** A decimal of the contract: digits before the point, and decimals after it (the scale). */
export interface DecimalLimits {
  readonly wholeDigits: number;
  readonly decimals: number;
}

/**
 * The limits of the contract, the same as `tamal_contracts.common` (`Cents`, `Count`, `Qty`,
 * `Pct`, `Rate`) and the models of an order: what is outside them is refused on both sides.
 * Zeros that change nothing ("01.50") are not counted, as on the server.
 */
export const MONEY_LIMITS = {
  /**
   * Largest amount, in centavos, in or out: 2^53 - 1. Also the largest unit price with its
   * modifiers, above or below zero.
   */
  maxCentavos: Number.MAX_SAFE_INTEGER,
  /**
   * Largest count: every whole number of a POS document that is not money. How many times a
   * modifier is taken, the number (`seq`) of a check, a seat, the guests, the parts of an
   * equal split, the times an order was reopened, the bills counted of one denomination.
   */
  maxCount: 9999,
  /** A quantity: above 0, up to 999999999999.999999. */
  qty: { wholeDigits: 12, decimals: 6 },
  /** A discount percentage: above 0, up to 100, 4 decimals. */
  percent: { wholeDigits: 3, decimals: 4 },
  /** A tax rate: from 0 to 9.9999, 4 decimals. */
  rate: { wholeDigits: 1, decimals: 4 },
} as const satisfies Record<string, number | DecimalLimits>;

const PLAIN_DECIMAL = /^(-?)([0-9]+)(?:\.([0-9]+))?$/;
export const MAX_CENTAVOS = BigInt(Number.MAX_SAFE_INTEGER);

export function scaleOf(limits: DecimalLimits): bigint {
  return 10n ** BigInt(limits.decimals);
}

/** The decimal string times 10^decimals, as an exact integer: "0.35" in millionths is 350000n. */
export function scaled(value: unknown, limits: DecimalLimits, what: string): bigint {
  const match = typeof value === 'string' ? PLAIN_DECIMAL.exec(value) : null;
  if (match === null) {
    throw new MoneyError(`${what} is not a plain decimal string: ${JSON.stringify(value)}`);
  }
  const whole = (match[2] ?? '').replace(/^0+/, '');
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  if (whole.length > limits.wholeDigits || fraction.length > limits.decimals) {
    throw new MoneyError(
      `${what} is ${JSON.stringify(value)}: at most ${limits.wholeDigits} digits before the ` +
        `point and ${limits.decimals} decimals are exact`,
    );
  }
  const digits = BigInt(whole + fraction.padEnd(limits.decimals, '0'));
  return match[1] === '-' ? -digits : digits;
}

/** A plain decimal string of any length as an exact fraction: "12.345" is 12345n / 1000n. */
export function fraction(value: unknown, what: string): [numerator: bigint, denominator: bigint] {
  const match = typeof value === 'string' ? PLAIN_DECIMAL.exec(value) : null;
  if (match === null) {
    throw new MoneyError(`${what} is not a plain decimal string: ${JSON.stringify(value)}`);
  }
  const decimals = match[3] ?? '';
  const digits = BigInt((match[2] ?? '') + decimals);
  return [match[1] === '-' ? -digits : digits, 10n ** BigInt(decimals.length)];
}

/**
 * numerator / denominator to the nearest integer, a half away from zero: 2.5 is 3 and -2.5 is
 * -3. This is Python's ROUND_HALF_UP, the "rounded half up" of the money rules.
 */
export function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new MoneyError('division by zero');
  const negative = numerator < 0n !== denominator < 0n;
  const n = abs(numerator);
  const d = abs(denominator);
  const quotient = (2n * n + d) / (2n * d);
  return negative ? -quotient : quotient;
}

export function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function sum(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

/** A whole number a JavaScript `number` carries exactly, from `least` to `most`, as a bigint. */
export function integer(
  value: unknown,
  what: string,
  least = -MAX_CENTAVOS,
  most = MAX_CENTAVOS,
): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new MoneyError(
      `${what} is ${String(value)}: not a whole number within ±(2^53 - 1), so it is not exact`,
    );
  }
  const exact = BigInt(value);
  if (exact < least || exact > most) {
    throw new MoneyError(`${what} is ${value}: it must be from ${least} to ${most}`);
  }
  return exact;
}

/** Back to a `number`, refusing what the contract cannot carry (as the server's models do). */
export function carried(value: bigint, what: string, least = -MAX_CENTAVOS): number {
  if (value < least || value > MAX_CENTAVOS) {
    throw new MoneyError(
      `${what} would be ${value}: outside ${least} to ${MAX_CENTAVOS} centavos, which the ` +
        'contract cannot carry',
    );
  }
  return Number(value);
}
