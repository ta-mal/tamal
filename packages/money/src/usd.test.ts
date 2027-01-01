import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MoneyError, usdValue } from './index';

/**
 * TM-2105 (proposed): what US dollars are worth in pesos, read from the file the Python tests
 * read (`packages/pos-core/tests/vectors/dollars.json`, `rounding`): US cents times the rate,
 * rounded once to the whole centavo, half up (`tamal_contracts.money.usd_value`).
 */
const VECTORS = new URL('../../pos-core/tests/vectors/dollars.json', import.meta.url);

interface Rounding {
  name: string;
  usd_cents: number;
  rate: string;
  pesos: number;
}

const { rounding } = JSON.parse(readFileSync(VECTORS, 'utf8')) as { rounding: Rounding[] };

describe('usdValue (vectors/dollars.json)', () => {
  it('has the rounding cases', () => {
    expect(rounding.length).toBeGreaterThanOrEqual(9);
  });

  it.each(rounding)('$name', ({ usd_cents, rate, pesos }) => {
    expect(usdValue(usd_cents, rate)).toBe(pesos);
  });

  it('refuses a rate that is not a plain decimal of the contract', () => {
    expect(() => usdValue(2000, '17.25001')).toThrow(MoneyError);
    expect(() => usdValue(2000, '10000')).toThrow(MoneyError);
    expect(() => usdValue(2000, '0')).toThrow(MoneyError);
    expect(() => usdValue(2000, '-1')).toThrow(MoneyError);
    expect(() => usdValue(2000, '1e3')).toThrow(MoneyError);
  });

  it('refuses dollars that are not whole US cents', () => {
    expect(() => usdValue(20.5, '17.25')).toThrow(MoneyError);
    expect(() => usdValue(-1, '17.25')).toThrow(MoneyError);
  });
});
