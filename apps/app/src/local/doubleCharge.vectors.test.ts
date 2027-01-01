import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { chargedOf, doubleCharges } from './doubleCharge';
import { billOf } from './doubleCharge.testing';
import { id } from './fixtures.testing';

/**
 * TM-2151 (waiter loop r130), read as on the server: both suites read the same cases
 * (`packages/api-contracts/vectors/double_charge.json`, `test_double_charge_2151.py`). A payment
 * is extra when the live payments of its check taken before it already covered the total.
 */
interface Case {
  name: string;
  total: number;
  payments: { amount: number; tip: number; t: number; by: string; reversed: boolean }[];
  expect: [number, number][];
}
const V = JSON.parse(
  readFileSync(
    new URL('../../../../packages/api-contracts/vectors/double_charge.json', import.meta.url),
    'utf-8',
  ),
) as { cases: Case[] };
const WHO: Record<string, string> = { cashier: id(12), manager: id(13) };

describe('double_charge.json: which payment of a check charged twice is extra (TM-2151)', () => {
  it('has the cases the server proves', () => {
    expect(V.cases.length).toBeGreaterThanOrEqual(8);
  });
  for (const c of V.cases) {
    it(c.name, () => {
      const bill = billOf(
        c.total,
        c.payments.map((p) => ({ ...p, by: WHO[p.by] ?? '' })),
      );
      expect(bill.checks[0]?.totals.total).toBe(c.total);
      const ids = (bill.payments ?? []).map((p) => p.id);
      const found = doubleCharges(bill);
      expect(
        found.map((each) => [ids.indexOf(each.payment.id), ids.indexOf(each.first.id)]),
      ).toEqual(c.expect);
      for (const each of found) {
        expect(chargedOf(each)).toBe(each.payment.amount + (each.payment.tip ?? 0));
      }
    });
  }
});
