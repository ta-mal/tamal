import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Asked, LineFact, PaymentFact } from './dishRefund';
import { planWhole } from './wholeBill';

/**
 * #1851 (proposed, recommended default "devolver-toda"): what "Devolver toda la cuenta" gives back
 * on the tablet against the server's, on the same cases (`whole_bills` of
 * `packages/api-contracts/vectors/dish_refund.json`): the dishes left and each payment's part.
 */
const FILE = new URL(
  '../../../../packages/api-contracts/vectors/dish_refund.json',
  import.meta.url,
);

interface Case {
  name: string;
  lines: Record<string, LineFact>;
  payments: Record<string, PaymentFact>;
  refunds: {
    id: string;
    at_ms: number;
    payment_id: string;
    items: [string, string][];
    amount: number;
    tip: number;
    whole?: string;
  }[];
  expected: {
    items: [string, string][];
    parts: { payment_id: string; amount: number; tip: number }[];
  } | null;
}

const { whole_bills: cases } = JSON.parse(readFileSync(FILE, 'utf8')) as { whole_bills: Case[] };

function run(each: Case) {
  const asked: Asked[] = each.refunds.map((r) => ({
    id: r.id,
    atMs: r.at_ms,
    paymentId: r.payment_id,
    items: r.items.map(([lineId, qty]) => ({ lineId, qty })),
    amount: r.amount,
    tip: r.tip,
    whole: r.whole ?? null,
  }));
  return planWhole(
    new Map(Object.entries(each.lines)),
    new Map(Object.entries(each.payments)),
    asked,
  );
}

describe('Devolver toda la cuenta on the tablet equals the server (whole_bills of dish_refund.json)', () => {
  it('has the cases the contract names', () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  it.each(cases)('$name', (each) => {
    const got = run(each);
    if (each.expected === null) {
      expect(got).toBeNull();
      return;
    }
    expect(got).not.toBeNull();
    expect(got?.items.map((i) => [i.lineId, i.qty])).toEqual(each.expected.items);
    expect(
      got?.parts.map((p) => ({ payment_id: p.paymentId, amount: p.amount, tip: p.tip })),
    ).toEqual(each.expected.parts);
  });
});
