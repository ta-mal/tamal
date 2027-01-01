import { readFileSync } from 'node:fs';
import type { OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { type Asked, type LineFact, type PaymentFact, refundData, workOut } from './dishRefund';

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
  lines: Record<
    string,
    { qty: string; net: number; live: boolean; free?: number; comped?: boolean }
  >;
  payments: Record<string, { amount: number; tip: number; reversed: boolean }>;
  refunds: {
    id: string;
    at_ms: number;
    payment_id: string;
    items: [string, string][];
    amount: number;
    tip: number;
    whole?: string;
  }[];
  expected: { id: string; computed: number; over: boolean }[];
}

type Data = Record<string, unknown>;
interface Reader {
  name: string;
  set: Data;
  items_set?: Data;
  null?: string[];
  reads: boolean;
}

const {
  cases,
  readers_base: readersBase,
  readers,
} = JSON.parse(readFileSync(FILE, 'utf8')) as {
  cases: Case[];
  readers_base: Data;
  readers: Reader[];
};

function merged(base: Data, changes: Data): Data {
  const out: Data = { ...base, ...changes };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null));
}

function readerData(each: Reader): Data {
  const data = merged(readersBase, each.set);
  if (each.items_set !== undefined) {
    const [first, ...rest] = data.items as Data[];
    data.items = [merged(first ?? {}, each.items_set), ...rest];
  }
  for (const key of each.null ?? []) data[key] = null;
  return data;
}

describe('the tablet reads the refund data the server reads (readers of dish_refund.json)', () => {
  it.each(readers)('$name', (each) => {
    const event = {
      id: '3e4c9f5b-8d7a-4f6e-8b1c-0d9e8f7a6b5c',
      kind: 'dish_refunded',
      at: '2026-12-13T19:30:00Z',
      by: '4f5d0a6c-9e8b-4a7f-9c2d-1e0f9a8b7c6d',
      data: readerData(each),
    } as unknown as OrderEvent;
    expect(refundData(event) !== null).toBe(each.reads);
  });
});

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
    whole: r.whole ?? null,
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
