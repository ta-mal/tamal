/**
 * TM-2105 (proposed): US dollars a guest pays with. Dollars are integer US cents, the rate
 * (pesos per US dollar) a decimal string of the contract (`UsdRate`: above 0, below 10000, up to
 * 4 decimals). Never a float.
 */
import { carried, divideHalfUp, integer, MoneyError, scaled, scaleOf } from './exact';

/** `UsdRate` of the contract: up to 4 digits before the point and 4 decimals. */
export const USD_RATE_LIMITS = { wholeDigits: 4, decimals: 4 } as const;

/** The rate in ten-thousandths, refused unless it is a rate of the contract (above 0). */
function rateOf(rate: string): bigint {
  const exact = scaled(rate, USD_RATE_LIMITS, 'the dollar rate');
  if (exact <= 0n) throw new MoneyError(`the dollar rate is ${rate}: it must be above 0`);
  return exact;
}

/** Whether `rate` is a dollar rate the contract carries ("17.25"; not "0", "17.25001"). */
export function isUsdRate(rate: string): boolean {
  try {
    rateOf(rate);
    return true;
  } catch {
    return false;
  }
}

/**
 * What US dollars are worth in pesos, in centavos: the US cents times the rate, rounded once to
 * the whole centavo, half up (`tamal_contracts.money.usd_value`, contract section 5). US$20.00
 * at 17.25 is 2000 x 17.25 = 34500 centavos ($345.00). A dollar payment's `tendered` is this.
 */
export function usdValue(usdCents: number, rate: string): number {
  const cents = integer(usdCents, 'the US cents', 0n);
  const value = divideHalfUp(cents * rateOf(rate), scaleOf(USD_RATE_LIMITS));
  return carried(value, 'the peso value of the dollars', 0n);
}
