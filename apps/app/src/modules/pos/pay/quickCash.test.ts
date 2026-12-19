import { describe, expect, it } from 'vitest';
import { quickCash } from './quickCash';

describe('quickCash (#1136): bills offered from what is charged, in centavos', () => {
  it('offers the next round amounts above the check, then a bill', () => {
    expect(quickCash(21000)).toEqual([25000, 30000, 50000]);
    expect(quickCash(43000)).toEqual([45000, 50000, 100000]);
    expect(quickCash(6000)).toEqual([10000, 20000, 50000]);
  });

  it('never offers the exact amount or less: Exacto is its own button', () => {
    expect(quickCash(50000)).toEqual([55000, 60000, 100000]);
    expect(quickCash(10000)).toEqual([15000, 20000, 50000]);
  });

  it('rounds a check with centavos up, with no floats', () => {
    expect(quickCash(21050)).toEqual([25000, 30000, 50000]);
    expect(quickCash(1)).toEqual([5000, 10000, 20000]);
  });

  it('still offers three for a big check', () => {
    expect(quickCash(125000)).toEqual([130000, 150000, 200000]);
  });

  it('offers nothing for an amount that is not a positive whole number of centavos', () => {
    expect(quickCash(0)).toEqual([]);
    expect(quickCash(-5)).toEqual([]);
    expect(quickCash(10.5)).toEqual([]);
  });
});
