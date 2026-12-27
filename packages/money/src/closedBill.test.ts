import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { billAfterRefunds, chargedOf } from './index';

const MAX = Number.MAX_SAFE_INTEGER;

describe('a closed bill’s figures (#1787)', () => {
  it('what a payment charged is the amount on the bill and its tip', () => {
    expect(chargedOf({ amount: centavos(13000), tip: centavos(1950) })).toBe(14950);
    expect(chargedOf({ amount: centavos(8500) })).toBe(8500);
    expect(chargedOf({ amount: centavos(8500), tip: null })).toBe(8500);
    // stops at the contract's limit instead of throwing on a screen
    expect(chargedOf({ amount: centavos(MAX), tip: centavos(1) })).toBe(MAX);
  });

  it('after refunds: what was given back and what the bill is worth now', () => {
    expect(billAfterRefunds(centavos(13000), [centavos(4500)])).toEqual({
      refunded: 4500,
      now: 8500,
    });
    expect(billAfterRefunds(centavos(15000), [centavos(3000), centavos(3000)])).toEqual({
      refunded: 6000,
      now: 9000,
    });
  });

  it('no refund gives nothing to show', () => {
    expect(billAfterRefunds(centavos(13000), [])).toBeNull();
  });

  it('an over-refund (flagged for a manager) is shown as it is, never hidden', () => {
    expect(billAfterRefunds(centavos(4500), [centavos(4500), centavos(4500)])).toEqual({
      refunded: 9000,
      now: -4500,
    });
  });
});
