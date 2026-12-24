import type { Centavos, Order } from '@tamal/api-client';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate, computeOrder, counts, splitEvenly, totalsMatch } from './index';
import { anOrder } from './testing/arbitraries';

/**
 * What must hold for any order, without asking the server: the property owners said their POS
 * breaks is that the checks of a split do not add up to the order. Here they always do.
 * The same properties as `packages/api-contracts/tests/test_money.py`, on the same kind of
 * random orders as `differential.test.ts`, with a fixed seed.
 */
const SEED = Number(process.env.TAMAL_MONEY_SEED ?? 163);

const add = (values: readonly number[]): bigint =>
  values.reduce((sum, value) => sum + BigInt(value), 0n);

function holds(order: Order): void {
  const result = computeOrder(order);
  const live = (result.lines ?? []).filter(counts).map((each) => each.amounts);
  const checks = [...result.checks].sort((a, b) => a.seq - b.seq).map((each) => each.totals);
  const { totals } = result;

  // the lines add up to the order
  expect(add(live.map((each) => each.net))).toBe(BigInt(totals.total));
  expect(add(live.map((each) => each.tax))).toBe(BigInt(totals.tax));
  expect(add(live.map((each) => each.discount))).toBe(BigInt(totals.discount));
  expect(live.every((each) => each.net === each.gross - each.discount)).toBe(true);
  expect(live.every((each) => each.tax >= 0 && each.tax <= each.net)).toBe(true);
  // the checks add up to the order
  expect(add(checks.map((each) => each.total))).toBe(BigInt(totals.total));
  expect(add(checks.map((each) => each.tax))).toBe(BigInt(totals.tax));
  expect(add(checks.map((each) => each.discount))).toBe(BigInt(totals.discount));
  expect(add(checks.map((each) => each.paid))).toBe(BigInt(totals.paid));
  expect(add(checks.map((each) => each.tip))).toBe(BigInt(totals.tip));
  for (const each of [totals, ...checks]) {
    expect(each.subtotal).toBe(each.total - each.tax);
    expect(each.due).toBe(each.total - each.paid);
  }
  if (result.split_mode === 'equal') {
    // equal parts differ by one centavo at most, and the first checks have the larger ones
    const parts = checks.map((each) => each.total);
    expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
    expect(parts).toEqual([...parts].sort((a, b) => b - a));
  }
  if (result.split_mode === 'by_seat') {
    // #1289: each check of the split is its seat's own dishes plus an equal share of the dishes
    // with no seat: the shares differ by one centavo at most, the first checks having more.
    const members = [...result.checks]
      .filter((each) => each.in_split !== false)
      .sort((a, b) => a.seq - b.seq);
    const shares = members.map((each) => {
      const own = (result.lines ?? [])
        .filter((l) => counts(l) && l.seat != null && l.check_id === each.id)
        .reduce((sum, l) => sum + BigInt(l.amounts.net), 0n);
      return BigInt(each.totals.total) - own;
    });
    const biggest = shares.reduce((a, b) => (a > b ? a : b));
    const smallest = shares.reduce((a, b) => (a < b ? a : b));
    expect(biggest - smallest <= 1n).toBe(true);
    expect(smallest >= 0n).toBe(true);
    expect(shares.every((share, i) => i === 0 || (shares[i - 1] ?? 0n) >= share)).toBe(true);
  }
  // computing twice changes nothing, and the result is what the server will accept
  expect(computeOrder(result)).toEqual(result);
  expect(totalsMatch(result)).toBe(true);
}

describe('for any order', () => {
  it('the lines and the checks add up to the order (2,000 random orders)', () => {
    fc.assert(fc.property(anOrder(), holds), { seed: SEED, numRuns: 2000 });
  });

  it('the checks of a split add up to the order (1,000 random splits)', () => {
    const split = anOrder().filter((order) => order.checks.length > 1);
    fc.assert(fc.property(split, holds), { seed: SEED, numRuns: 1000 });
  });

  it('the same holds for orders of hundreds of lines and for huge amounts', () => {
    fc.assert(fc.property(anOrder({ minLines: 100, maxLines: 400 }), holds), {
      seed: SEED,
      numRuns: 50,
    });
    const computable = anOrder({ large: true }).filter((order) => {
      try {
        computeOrder(order);
        return true;
      } catch {
        return false; // beyond what the contract carries: refused, tested elsewhere
      }
    });
    fc.assert(fc.property(computable, holds), { seed: SEED, numRuns: 500 });
  });

  it('an even split always sums to the total, with parts at most one centavo apart', () => {
    fc.assert(
      fc.property(fc.maxSafeNat(), fc.integer({ min: 1, max: 60 }), (total, parts) => {
        const shares = splitEvenly(total as Centavos, parts);
        expect(shares).toHaveLength(parts);
        expect(add(shares)).toBe(BigInt(total));
        expect((shares[0] ?? 0) - (shares.at(-1) ?? 0)).toBeLessThanOrEqual(1);
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });

  it('an allocation always sums to the total, and no share is far from its proportion', () => {
    const weights = fc
      .array(fc.oneof(fc.maxSafeNat(), fc.nat(5000)), { minLength: 1, maxLength: 40 })
      .filter((all) => all.some((weight) => weight > 0));
    fc.assert(
      fc.property(fc.maxSafeNat(), weights, (total, all) => {
        const shares = allocate(total as Centavos, all as Centavos[]);
        expect(add(shares)).toBe(BigInt(total));
        const weightSum = add(all);
        shares.forEach((share, i) => {
          // within one centavo of total x weight / sum of weights, in exact integers
          const exactTimesSum = BigInt(total) * BigInt(all[i] ?? 0);
          const low = exactTimesSum / weightSum;
          expect(BigInt(share) === low || BigInt(share) === low + 1n).toBe(true);
        });
      }),
      { seed: SEED, numRuns: 1000 },
    );
  });
});
