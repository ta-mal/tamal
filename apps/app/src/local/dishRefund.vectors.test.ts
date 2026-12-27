import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type Asked, type LineFact, type PaymentFact, workOut } from './dishRefund';

/**
 * #1679: the amount rule of "Devolver un platillo" on the tablet against the server's, on the
 * same cases (`packages/api-contracts/vectors/dish_refund.json`, which the Python tests prove is
 * current): each refund's amount by the rule and whether it went over, in the order of
 * (`at_ms`, id), whatever order the refunds arrive in.
 */
const FILE = new URL(
  '../../../../packages/api-contracts/vectors/dish_refund.json',
  import.meta.url,
);

interface Case {
  name: string;
  lines: Record<string, { qty: string; net: number; live: boolean }>;
  payments: Record<string, { amount: number; tip: number; reversed: boolean }>;
  refunds: {
    id: string;
    at_ms: number;
    payment_id: string;
    items: [string, string][];
    amount: number;
    tip: number;
  }[];
  expected: { id: string; computed: number; over: boolean }[];
}

const { cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { cases: Case[] };

function run(each: Case, reversed: boolean) {
  const lines = new Map<string, LineFact>(Object.entries(each.lines));
  const payments = new Map<string, PaymentFact>(Object.entries(each.payments));
  const asked: Asked[] = each.refunds.map((r) => ({
    id: r.id,
    atMs: r.at_ms,
    paymentId: r.payment_id,
    items: r.items.map(([lineId, qty]) => ({ lineId, qty })),
    amount: r.amount,
    tip: r.tip,
  }));
  return workOut(lines, payments, reversed ? [...asked].reverse() : asked);
}

describe('the dish refund rule on the tablet equals the server (vectors/dish_refund.json)', () => {
  it('has the cases the contract names', () => {
    expect(cases.length).toBeGreaterThanOrEqual(12);
  });

  it.each(cases)('$name', (each) => {
    expect(run(each, false)).toEqual(each.expected);
  });

  it.each(cases)('$name: whatever order the refunds arrive in', (each) => {
    expect(run(each, true)).toEqual(each.expected);
  });
});
