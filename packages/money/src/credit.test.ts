import { readFileSync } from 'node:fs';
import type { Centavos, Check } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { creditOfChecks, netDuesOf } from './index';

/** #1058: the cases the Python `net_dues` passes too: `packages/api-contracts/vectors/net_dues.json`. */
const VECTORS = new URL('../../api-contracts/vectors/net_dues.json', import.meta.url);

interface Case {
  name: string;
  checks: { seq: number; in_split: boolean; due: number }[];
  net: number[];
}

const { cases } = JSON.parse(readFileSync(VECTORS, 'utf8')) as { cases: Case[] };

describe('creditOfChecks stops at the money cap (#1061)', () => {
  it('never reads more than the cap, even when the sum of overpaid checks is not exact', () => {
    const over = (index: number) =>
      ({
        id: `over-${index}`,
        seq: index,
        in_split: true,
        totals: { due: -Number.MAX_SAFE_INTEGER as Centavos },
      }) as unknown as Check;
    expect(creditOfChecks([over(1), over(2), over(3)])).toBe(Number.MAX_SAFE_INTEGER);
    expect(creditOfChecks([over(1)])).toBe(Number.MAX_SAFE_INTEGER);
    expect(creditOfChecks([])).toBe(0);
  });
});

describe('netDuesOf: the credit goes to the checks that still owe', () => {
  it.each(cases)('$name', ({ checks, net }) => {
    const made = checks.map(
      (check, index) =>
        ({
          id: `check-${index}`,
          seq: check.seq,
          in_split: check.in_split,
          totals: { due: check.due as Centavos },
        }) as unknown as Check,
    );
    const owed = netDuesOf(made);
    expect(made.map((check) => owed.get(check.id))).toEqual(net);
  });
});
