import { DECIMAL_STRING_PATTERN } from './generated/contract';
import type { Centavos, DecimalString } from './generated/schemas';

/**
 * The two wire types of the contract that are easy to get wrong (docs/tamal/03-api-contract.md,
 * section 1). Both are branded in the generated types: a plain `number` is not a `Centavos`
 * and a plain `string` is not a `DecimalString`, so pesos, floats and free text cannot reach a
 * request by accident. Reading costs nothing: a `Centavos` is still a number and a
 * `DecimalString` is still a string.
 */

const DECIMAL = new RegExp(DECIMAL_STRING_PATTERN);

export function isCentavos(value: unknown): value is Centavos {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/**
 * Marks an integer as centavos: `centavos(2800)` is $28.00.
 * Throws for anything that is not a whole number, so a float never becomes money silently.
 */
export function centavos(value: number): Centavos {
  if (!isCentavos(value)) {
    throw new RangeError(`Not a whole number of centavos: ${value}`);
  }
  return value;
}

export function isDecimalString(value: unknown): value is DecimalString {
  return typeof value === 'string' && DECIMAL.test(value);
}

/**
 * Marks a string as a decimal of the contract: `decimal('1.5')`, `decimal('0.16')`.
 * It takes a string on purpose: a number would already have gone through a float.
 */
export function decimal(value: string): DecimalString {
  if (!isDecimalString(value)) {
    throw new RangeError(`Not a plain decimal string: ${JSON.stringify(value)}`);
  }
  return value;
}
