import { readFileSync } from 'node:fs';
import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { computeOrder, totalsMatch } from './index';
import { noAmounts, noTotals } from './testing/build';

/**
 * The cases every implementation of the money rules must pass, read from the file the Python
 * tests read: `packages/api-contracts/vectors/totals.json`. There is no copy of it here.
 */
const VECTORS = new URL('../../api-contracts/vectors/totals.json', import.meta.url);

interface Case {
  name: string;
  why: string;
  /** A few numbers worked out by hand. */
  expect: Record<string, number | number[]>;
  /** The whole document, with the right amounts. */
  order: Order;
}

const { cases } = JSON.parse(readFileSync(VECTORS, 'utf8')) as { cases: Case[] };

/** The same order as a device has it before it computes: no amount, every check open. */
function withoutAmounts(order: Order): Order {
  return {
    ...order,
    lines: (order.lines ?? []).map((line) => ({ ...line, amounts: noAmounts() })),
    checks: order.checks.map((check) => ({ ...check, totals: noTotals(), status: 'open' })),
    totals: noTotals(),
  };
}

function byHand(order: Order): Record<string, number | number[]> {
  const bySeq = [...order.checks].sort((a, b) => a.seq - b.seq);
  return {
    ...order.totals,
    line_discounts: (order.lines ?? []).map((line) => line.amounts.discount),
    line_nets: (order.lines ?? []).map((line) => line.amounts.net),
    check_totals: bySeq.map((check) => check.totals.total),
    check_taxes: bySeq.map((check) => check.totals.tax),
    change: (order.payments ?? []).reduce((sum, payment) => sum + (payment.change ?? 0), 0),
  };
}

describe('the shared vectors (vectors/totals.json)', () => {
  it('has every case the contract names', () => {
    expect(cases.length).toBeGreaterThanOrEqual(18);
    expect(cases.map((each) => each.name)).toContain('superseded_line');
    // #1905: an option taken twice charges its price twice, on the tablet as on the server.
    expect(cases.map((each) => each.name)).toContain('modifiers_repeated');
    expect(new Set(cases.map((each) => each.name)).size).toBe(cases.length);
  });

  describe.each(cases)('$name', ({ order, expect: numbers }) => {
    it('recomputes to itself', () => {
      expect(totalsMatch(order)).toBe(true);
      expect(computeOrder(order)).toEqual(order);
    });

    it('gets the same document from the facts alone', () => {
      expect(computeOrder(withoutAmounts(order))).toEqual(order);
    });

    it('gives the numbers worked out by hand', () => {
      expect(byHand(computeOrder(withoutAmounts(order)))).toMatchObject(numbers);
    });
  });
});
