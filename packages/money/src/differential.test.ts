import {
  centavos,
  type Centavos,
  decimal,
  type DecimalString,
  type Discount,
  type Order,
} from '@tamal/api-client';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  allocate,
  computeOrder,
  discountAmount,
  expectedCash,
  MoneyError,
  roundHalfUp,
  splitEvenly,
  taxIncluded,
  tipSuggestions,
  totalsMatch,
} from './index';
import { anOrder, fromUnits } from './testing/arbitraries';
import { check, line, modifier, order as anOrderOf, STAFF, T0 } from './testing/build';
import {
  aBrokenDiscount,
  aDiscountAtALimit,
  anOrderAtItsLimits,
  anOrderBeyondALimit,
  anOrderOfAnySize,
} from './testing/limits';
import { canAskPython, type Reference, startReference } from './testing/reference';

/**
 * The TypeScript engine against the server's (`tamal_contracts.money`, in Python), on random
 * orders: every amount of every line, of every check and of the order must be the same
 * centavo. An order with a fact beyond a limit of the contract must be refused by each of the
 * two, and one with facts exactly at a limit computed by each (`testing/limits.ts`).
 *
 * The orders are random but always the same ones: the seed is fixed, so a failure in CI is the
 * same failure on a laptop. fast-check prints the smallest order that fails. To look further:
 *
 *   TAMAL_MONEY_SEED=7 TAMAL_MONEY_RUNS=100000 pnpm --filter @tamal/money test
 *
 * `TAMAL_MONEY_RUNS` is the number of ordinary random orders (default 20,000); the other
 * properties run in proportion.
 */
const SEED = Number(process.env.TAMAL_MONEY_SEED ?? 163);
const RUNS = Number(process.env.TAMAL_MONEY_RUNS ?? 20_000);
if (!Number.isSafeInteger(SEED) || !Number.isSafeInteger(RUNS) || RUNS < 1) {
  throw new Error('TAMAL_MONEY_SEED and TAMAL_MONEY_RUNS must be whole numbers.');
}
const runs = (divisor: number): fc.Parameters<unknown> => ({
  seed: SEED,
  numRuns: Math.ceil(RUNS / divisor),
});

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MAX = BigInt(MAX_SAFE);
const exact = (text: string): boolean => BigInt(text) >= -MAX && BigInt(text) <= MAX;

/** Every amount the rules compute, by id, so two documents can be compared field by field. */
function moneyOf(order: Order): object {
  return {
    totals: order.totals,
    lines: Object.fromEntries((order.lines ?? []).map((each) => [each.id, each.amounts])),
    checks: Object.fromEntries(
      order.checks.map((each) => [each.id, { totals: each.totals, status: each.status }]),
    ),
  };
}

describe.skipIf(!canAskPython)('against the Python reference', () => {
  let python: Reference;
  const seen = { computed: 0, refused: 0 };

  beforeAll(() => {
    python = startReference();
  });
  afterAll(() => {
    python.stop();
  });

  /** Both give the same amounts, or both refuse the order. */
  async function agreeOn(order: Order): Promise<void> {
    const answer = await python.ask('order', { order });
    if (answer.ok) {
      const mine = computeOrder(order);
      expect(moneyOf(mine)).toEqual(moneyOf(answer.order));
      expect(totalsMatch(mine)).toBe(true);
      seen.computed += 1;
    } else {
      expect(() => computeOrder(order)).toThrow(MoneyError);
      seen.refused += 1;
    }
  }

  /** The same for one function. Python sends its integers as text, so none loses digits. */
  function agreeOnResult(
    answer: { ok: true; result: string | string[] } | { ok: false },
    mine: () => number | number[],
  ): void {
    if (answer.ok && [answer.result].flat().every(exact)) {
      expect([mine()].flat().map(String)).toEqual([answer.result].flat());
    } else {
      // Refused by the server, or beyond what a JavaScript number carries exactly.
      expect(mine).toThrow(MoneyError);
    }
  }

  it('starts, and answers the simplest order', async () => {
    const order = anOrderOf([line(1, 2800, '2')]);
    const answer = await python.ask('order', { order });
    expect(answer).toMatchObject({ ok: true, order: { totals: { total: 5600, tax: 772 } } });
  }, 120_000);

  it(`computes ${RUNS} random orders to the same centavo`, async () => {
    seen.computed = 0;
    await fc.assert(fc.asyncProperty(anOrder(), agreeOn), runs(1));
    expect(seen.computed).toBe(RUNS); // an order a restaurant could have is never refused
  }, 300_000);

  it('computes orders of 100 to 300 lines to the same centavo', async () => {
    await fc.assert(
      fc.asyncProperty(anOrder({ minLines: 100, maxLines: 300 }), agreeOn),
      runs(100),
    );
  }, 300_000);

  it('computes amounts near the largest the contract carries, or refuses them too', async () => {
    seen.computed = 0;
    seen.refused = 0;
    await fc.assert(fc.asyncProperty(anOrder({ large: true }), agreeOn), runs(5));
    expect(seen.computed).toBeGreaterThan(0);
  }, 300_000);

  it('refuses, as the server does, every order with one fact beyond a limit', async () => {
    await fc.assert(
      fc.asyncProperty(anOrderBeyondALimit(), async (order) => {
        // Not "the two agree": each one must refuse, so neither can let a fact through.
        const answer = await python.ask('order', { order });
        expect(answer.ok, 'the server computed an order beyond a limit').toBe(false);
        expect(() => computeOrder(order)).toThrow(MoneyError);
      }),
      runs(2),
    );
  }, 300_000);

  it('computes, as the server does, every order with facts exactly at a limit', async () => {
    await fc.assert(
      fc.asyncProperty(anOrderAtItsLimits(), async (order) => {
        const answer = await python.ask('order', { order });
        if (!answer.ok) throw new Error(`the server refuses a valid order: ${answer.error}`);
        expect(moneyOf(computeOrder(order))).toEqual(moneyOf(answer.order));
      }),
      runs(2),
    );
  }, 300_000);

  it('refuses amounts beyond 2^53 - 1 centavos when the server does, and only then', async () => {
    seen.computed = 0;
    seen.refused = 0;
    await fc.assert(fc.asyncProperty(anOrderOfAnySize(), agreeOn), runs(2));
    // The generator must keep reaching both sides of the largest amount.
    expect(seen.computed).toBeGreaterThan(RUNS / 100);
    expect(seen.refused).toBeGreaterThan(RUNS / 100);
  }, 300_000);

  it('pushes what it computed without a totals_mismatch', async () => {
    await fc.assert(
      fc.asyncProperty(anOrder(), async (order) => {
        const mine = computeOrder(order);
        const answer = await python.ask('push', { order: mine });
        if (!answer.ok || answer.order === null) throw new Error(JSON.stringify(answer));
        expect(answer.outcome).toBe('applied');
        expect(answer.flags).not.toContain('totals_mismatch');
        expect(moneyOf(answer.order)).toEqual(moneyOf(mine));
      }),
      runs(5),
    );
  }, 300_000);

  it('is told about a single wrong centavo (the push check has teeth)', async () => {
    const mine = computeOrder(anOrderOf([line(1, 2800, '2'), line(2, 5500)]));
    const wrong: Order = {
      ...mine,
      totals: { ...mine.totals, tax: centavos(mine.totals.tax + 1) },
    };
    const answer = await python.ask('push', { order: wrong });
    expect(answer).toMatchObject({ ok: true, flags: ['totals_mismatch'] });
  });

  it('agrees on the four cases the contract used to let through', async () => {
    const one = line(1, 2800, '2');
    const refusedByBoth = async (order: Order): Promise<void> => {
      const answer = await python.ask('order', { order });
      expect(answer.ok).toBe(false);
      expect(() => computeOrder(order)).toThrow(MoneyError);
    };
    // 1. a JSON number where a decimal string belongs
    await refusedByBoth(anOrderOf([{ ...one, qty: 2 as unknown as DecimalString }]));
    // 2. a negative tax rate: on 4 centavos the tax came out as 0, and -1 divided by zero
    await refusedByBoth(anOrderOf([line(1, 4, '1', { rate: '-0.1' })]));
    await refusedByBoth(anOrderOf([line(1, 2800, '1', { rate: '-1' })]));
    // 3. a unit price so far below zero that the server's arithmetic ran out of digits
    const absurd = { ...modifier(1, -Number.MAX_SAFE_INTEGER), qty: 1_110_223_024_626 };
    await refusedByBoth(anOrderOf([{ ...line(1, 0), modifiers: [absurd] }]));
    await refusedByBoth(anOrderOf([{ ...line(1, 0), modifiers: [modifier(1, -MAX_SAFE, 2)] }]));
    // 4. a count no document can carry
    await refusedByBoth(anOrderOf([{ ...one, modifiers: [modifier(1, 0, 10_000)] }]));
    await refusedByBoth(anOrderOf([one], { checks: [{ ...check(1), seq: 10_000 }] }));
    // and the widest line there is computes on both sides: a gross of 0
    seen.computed = 0;
    await agreeOn(
      anOrderOf([{ ...line(1, 0, '999999999999.999999'), modifiers: [modifier(1, -MAX_SAFE)] }]),
    );
    expect(seen.computed).toBe(1);
  });

  const anyCentavos = fc.oneof(fc.maxSafeInteger(), fc.integer({ min: -1000, max: 100_000 }));
  const someCentavos = fc.oneof(fc.maxSafeNat(), fc.nat(100_000), fc.constant(0));

  it('splits evenly like the server', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(someCentavos, fc.integer({ min: -5, max: 50 })),
        fc.integer({ min: -1, max: 40 }),
        async (total, parts) => {
          const answer = await python.ask('split_evenly', {
            total: String(total),
            parts: String(parts),
          });
          agreeOnResult(answer, () => splitEvenly(total as Centavos, parts));
        },
      ),
      runs(5),
    );
  }, 120_000);

  it('allocates like the server', async () => {
    const weight = fc.oneof(
      { weight: 8, arbitrary: someCentavos },
      { weight: 1, arbitrary: fc.constant(-1) },
    );
    await fc.assert(
      fc.asyncProperty(
        someCentavos,
        fc.array(weight, { maxLength: 12 }),
        async (total, weights) => {
          const answer = await python.ask('allocate', {
            total: String(total),
            weights: weights.map(String),
          });
          agreeOnResult(answer, () => allocate(total as Centavos, weights as Centavos[]));
        },
      ),
      runs(5),
    );
  }, 120_000);

  it('finds the tax inside an amount like the server', async () => {
    const rate = fc.oneof(
      fc.bigInt({ min: -99_999n, max: 99_999n }).map((units) => fromUnits(units, 4)),
      fc.constantFrom('0.16', '0.08', '0', '-1', '10', '0.00001', '0.160'),
    );
    await fc.assert(
      fc.asyncProperty(anyCentavos, rate, async (net, text) => {
        const answer = await python.ask('tax_included', { net: String(net), rate: text });
        if (text.startsWith('-')) expect(answer.ok, `a rate of ${text}`).toBe(false);
        agreeOnResult(answer, () => taxIncluded(net as Centavos, decimal(text)));
      }),
      runs(5),
    );
  }, 120_000);

  it('applies a discount like the server, and refuses the same ones', async () => {
    const ask = (base: number, discount: unknown) =>
      python.ask('discount_amount', { base: String(base), discount });
    await fc.assert(
      fc.asyncProperty(anyCentavos, aDiscountAtALimit(), async (base, discount) => {
        const answer = await ask(base, discount);
        expect(answer.ok).toBe(true);
        agreeOnResult(answer, () => discountAmount(base as Centavos, discount as Discount | null));
      }),
      runs(10),
    );
    await fc.assert(
      fc.asyncProperty(anyCentavos, aBrokenDiscount(), async (base, discount) => {
        expect((await ask(base, discount)).ok).toBe(false);
        expect(() => discountAmount(base as Centavos, discount as Discount)).toThrow(MoneyError);
      }),
      runs(10),
    );
  }, 120_000);

  it('takes a courtesy on some of a line units like the server (#1744)', async () => {
    const lineQty = fc.oneof(
      fc.integer({ min: 1, max: 9999 }).map(String),
      fc.constantFrom('1.5', '2.000', '0.25', '999999999999', '3.000001'),
    );
    await fc.assert(
      fc.asyncProperty(
        anyCentavos,
        fc.integer({ min: 1, max: 9999 }),
        lineQty,
        async (base, qty, of) => {
          const discount = { kind: 'courtesy', qty, reason_code: 'promo', at: T0, by: STAFF };
          const answer = await python.ask('discount_amount', {
            base: String(base),
            discount,
            qty: of,
          });
          expect(answer.ok).toBe(true);
          agreeOnResult(answer, () =>
            discountAmount(base as Centavos, discount as Discount, decimal(of)),
          );
        },
      ),
      runs(10),
    );
  }, 120_000);

  it('rounds half up like the server', async () => {
    const digits = (max: number): fc.Arbitrary<string> =>
      fc.bigInt({ min: 0n, max: 10n ** BigInt(max) - 1n }).map(String);
    const value = fc
      .tuple(
        fc.constantFrom('', '-'),
        fc.oneof(digits(3), digits(20)),
        fc.oneof(fc.constantFrom('', '5', '50', '49', '4999999999', '5000000001'), digits(12)),
      )
      .map(([sign, whole, decimals]) => sign + whole + (decimals ? `.${decimals}` : ''));
    await fc.assert(
      fc.asyncProperty(value, async (text) => {
        const answer = await python.ask('round_half_up', { value: text });
        agreeOnResult(answer, () => roundHalfUp(decimal(text)));
      }),
      runs(5),
    );
  }, 120_000);

  it('suggests the same tips as the server, and refuses the same ones', async () => {
    // A total a check can have, and percents as `PosSettings.tip_presets_pct` carries them:
    // up to 3 digits and 4 decimals. A negative one, and a tip beyond 2^53 - 1, are refused.
    const total = fc.oneof(
      fc.integer({ min: 0, max: 5_000_000 }),
      fc.maxSafeNat(),
      fc.constantFrom(0, 1, 4, 5, 3333, MAX_SAFE),
    );
    const percent = fc.oneof(
      fc.constantFrom('10', '15', '20', '12.5', '0', '100', '999.9999', '-5', '0.0001', '10.0'),
      fc.bigInt({ min: 0n, max: 300_000n }).map((units) => fromUnits(units, 4)),
      fc.bigInt({ min: -100n, max: 9_999_999n }).map((units) => fromUnits(units, 4)),
    );
    let refused = 0;
    await fc.assert(
      fc.asyncProperty(total, fc.array(percent, { maxLength: 4 }), async (amount, percents) => {
        const answer = await python.ask('tip_suggestions', {
          total: String(amount),
          percents,
        });
        if (!answer.ok) refused += 1;
        if (percents.some((each) => each.startsWith('-'))) expect(answer.ok).toBe(false);
        agreeOnResult(answer, () =>
          tipSuggestions(amount as Centavos, percents.map(decimal)).map((each) => each.amount),
        );
      }),
      runs(5),
    );
    expect(refused).toBeGreaterThan(0);
  }, 120_000);

  it('expects the same cash in the drawer as the server', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(anyCentavos, anyCentavos, anyCentavos, anyCentavos, anyCentavos, anyCentavos),
        async ([openingFloat, cashPayments, cashIn, cashOut, withdrawals, corrections]) => {
          const answer = await python.ask('expected_cash', {
            opening_float: String(openingFloat),
            cash_payments: String(cashPayments),
            cash_in: String(cashIn),
            cash_out: String(cashOut),
            withdrawals: String(withdrawals),
            corrections: String(corrections),
          });
          agreeOnResult(answer, () =>
            expectedCash({
              openingFloat: openingFloat as Centavos,
              cashPayments: cashPayments as Centavos,
              cashIn: cashIn as Centavos,
              cashOut: cashOut as Centavos,
              withdrawals: withdrawals as Centavos,
              corrections: corrections as Centavos,
            }),
          );
        },
      ),
      runs(5),
    );
  }, 120_000);
});
