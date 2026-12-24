import { describe, expect, it } from 'vitest';
import { DIVIDE_PARTS, firstShare } from './divide';

describe('Dividir el pago: the first part of an equal division', () => {
  it('offers 2, 3 and 4', () => {
    expect(DIVIDE_PARTS).toEqual([2, 3, 4]);
  });

  it('takes an even share when it divides exactly', () => {
    expect(firstShare(43000, 2)).toBe(21500);
  });

  it('gives the extra centavo to the first part, so the parts sum to the total', () => {
    // $100.00 in 3: 33.34 + 33.33 + 33.33
    expect(firstShare(10000, 3)).toBe(3334);
    // the rest, paid as two more parts, still adds up to the check
    const rest = 10000 - firstShare(10000, 3);
    expect(rest).toBe(6666);
    expect(firstShare(rest, 2) + (rest - firstShare(rest, 2))).toBe(rest);
  });

  it('never exceeds what is due, even for one centavo', () => {
    expect(firstShare(1, 4)).toBe(1);
    expect(firstShare(3, 4)).toBe(1);
  });

  it('is 0 when nothing is due', () => {
    expect(firstShare(0, 3)).toBe(0);
  });
});
