import { describe, expect, it } from 'vitest';
import { countTotal, differenceOf, nextDenomination, stepCount, toCounted } from './count';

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

describe('the count stepper (D23)', () => {
  it('adds and takes away one, never below 0 or past 4 digits', () => {
    expect(stepCount('', 1)).toBe('1');
    expect(stepCount('3', 1)).toBe('4');
    expect(stepCount('3', -1)).toBe('2');
    expect(stepCount('0', -1)).toBe('0');
    // A mis-tap on "−" of an untouched row must not count it as typed (an empty drawer never closes).
    expect(stepCount('', -1)).toBe('');
    expect(toCounted({ 50000: stepCount('', -1) })).toEqual([]);
    expect(stepCount('9999', 1)).toBe('9999');
  });

  it('moves to the next denomination, biggest first, and stops at the last', () => {
    expect(nextDenomination(100000)).toBe(50000);
    expect(nextDenomination(100)).toBe(50);
    expect(nextDenomination(50)).toBeNull();
    expect(nextDenomination(77)).toBeNull();
  });
});

describe('the difference of the close (D23)', () => {
  it('a shortfall is red and says Falta with the amount', () => {
    expect(differenceOf(-12000)).toEqual({ kind: 'short', amount: 12000 });
  });

  it('a surplus is plain, an exact count is Cuadra', () => {
    expect(differenceOf(500)).toEqual({ kind: 'over', amount: 500 });
    expect(differenceOf(0)).toEqual({ kind: 'exact', amount: 0 });
  });
});
