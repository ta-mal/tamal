import { describe, expect, it } from 'vitest';
import { shares } from './shares';

describe('shares', () => {
  it('rounds to whole percents that add up to 100', () => {
    expect(shares([1, 1, 1])).toEqual(['34%', '33%', '33%']);
    expect(shares([62_800, 27_700, 9_500])).toEqual(['63%', '28%', '9%']);
    expect(shares([155_000, 0])).toEqual(['100%', '0%']);
  });

  it('says "<1%" for what is under one percent, and never 100% beside it', () => {
    expect(shares([99_600, 400])).toEqual(['99%', '<1%']);
    expect(shares([99_001, 999])).toEqual(['99%', '<1%']);
    expect(shares([99_000, 1_000])).toEqual(['99%', '1%']);
    expect(shares([999_999_999, 1])).toEqual(['99%', '<1%']);
  });

  it('does not take from the others more than the small ones are worth', () => {
    // three of 0.9%: the other two are 97.3% together
    expect(shares([50_000, 47_300, 900, 900, 900])).toEqual(['50%', '47%', '<1%', '<1%', '<1%']);
  });

  it('has nothing to divide without an amount', () => {
    expect(shares([])).toEqual([]);
    expect(shares([0, 0])).toEqual(['0%', '0%']);
  });
});
