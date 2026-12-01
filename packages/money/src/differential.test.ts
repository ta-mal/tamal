import { centavos, type Centavos, decimal, type Discount, type Order } from '@tamal/api-client';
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
  totalsMatch,
} from './index';
import { aHostileDiscount, aHostileOrder, anOrder, fromUnits } from './testing/arbitraries';
import { line, modifier, order as anOrderOf } from './testing/build';
import { canAskPython, type Reference, startReference } from './testing/reference';

/**
 * The TypeScript engine against the server's (`tamal_contracts.money`, in Python), on random
 * orders: every amount of every line, of every check and of the order must be the same
 * centavo, and what one refuses the other must refuse.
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

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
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

  it('refuses exactly the orders the server refuses, at every limit', async () => {
    seen.computed = 0;
    seen.refused = 0;
    await fc.assert(fc.asyncProperty(aHostileOrder(), agreeOn), runs(1));
    // The generator must keep reaching both sides of the limits.
    expect(seen.computed).toBeGreaterThan(RUNS / 10);
    expect(seen.refused).toBeGreaterThan(RUNS / 10);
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

  it('refuses a line at the edge of the 28 digits the server computes with, and not before', async () => {
    // qty 0.5 x a unit price of -(2 x 10^28 - 1) centavos is -(10^28 - 0.5): the server rounds
    // it to 10^28 and gives up. Two centavos less and the line is a gross of 0 on both sides.
    const lineOf = (twiceTheProduct: bigint): Order =>
      anOrderOf([
        {
          ...line(1, 0, '0.5'),
          modifiers: [
            { ...modifier(1, -Number.MAX_SAFE_INTEGER), qty: Number(twiceTheProduct / MAX) },
            modifier(2, -Number(twiceTheProduct % MAX)),
          ],
        },
      ]);
    seen.computed = 0;
    seen.refused = 0;
    await agreeOn(lineOf(2n * 10n ** 28n - 1n));
    expect(seen).toEqual({ computed: 0, refused: 1 });
    await agreeOn(lineOf(2n * 10n ** 28n - 3n));
    expect(seen).toEqual({ computed: 1, refused: 1 });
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
        agreeOnResult(answer, () => taxIncluded(net as Centavos, decimal(text)));
      }),
      runs(5),
    );
  }, 120_000);

  it('applies a discount like the server', async () => {
    await fc.assert(
      fc.asyncProperty(anyCentavos, aHostileDiscount(), async (base, discount) => {
        const answer = await python.ask('discount_amount', { base: String(base), discount });
        agreeOnResult(answer, () => discountAmount(base as Centavos, discount as Discount | null));
      }),
      runs(5),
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
