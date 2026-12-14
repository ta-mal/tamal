import { describe, expect, it } from 'vitest';
import { countTotal, toCounted } from './count';

describe('the blind count', () => {
  it('adds each denomination times how many, in centavos', () => {
    expect(countTotal({ 50000: '2', 100: '3', 50: '1' })).toBe(100350);
  });

  it('leaves out what was not typed and keeps a typed zero', () => {
    expect(toCounted({ 50000: '0', 2000: '', 100: '4' })).toEqual([
      { denomination: 50000, count: 0 },
      { denomination: 100, count: 4 },
    ]);
  });

  it('nothing typed is 0', () => {
    expect(countTotal({})).toBe(0);
  });
});
