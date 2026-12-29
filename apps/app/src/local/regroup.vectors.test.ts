import { readFileSync } from 'node:fs';
import type { Check, Order, OrderLine, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { centerChecks, regroupPlan } from './regroup';

/**
 * #2018: "Dividir" after a check was paid and a dish "al centro", read as on the server: both
 * suites read the same cases (`packages/pos-core/tests/vectors/regroup.json`,
 * `test_regroup_2018.py`). The money of `expect.owed` is checked on the server's side and in
 * `splitDocs.regroup.test.ts`.
 */
interface Spec {
  split: Order['split_mode'];
  status: Order['status'];
  checks: number;
  out: number[];
  lines: [number, number, number | null, number[], boolean, number][];
  payments: [number, boolean][];
  owing: number[];
}
interface RegroupCase {
  name: string;
  order: Spec;
  choice: { count: number; place: Record<string, number>; share: Record<string, number[]> };
  expect: {
    refused: string | null;
    check: number | null;
    count: number;
    places: Record<string, [number, number[]]>;
  };
}
interface CenterCase {
  name: string;
  order: Spec;
  expect: number[];
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/regroup.json', import.meta.url),
    'utf-8',
  ),
) as { regroup: RegroupCase[]; center: CenterCase[] };

const vid = (kind: number, n: number): string =>
  `00000000-0000-0000-${kind.toString(16).padStart(4, '0')}-${n.toString(16).padStart(12, '0')}`;

function docOf(spec: Spec): Order {
  const standing = new Set(spec.payments.filter(([, reversed]) => !reversed).map(([c]) => c));
  const checks = Array.from(
    { length: spec.checks },
    (_, i) =>
      ({
        id: vid(1, i + 1),
        seq: i + 1,
        in_split: !spec.out.includes(i + 1),
        status: standing.has(i + 1) && !spec.owing.includes(i + 1) ? 'paid' : 'open',
        equal_part: spec.split === 'equal' ? { part: i + 1, parts: spec.checks } : null,
      }) as Check,
  );
  const lines = spec.lines.map(
    ([n, checkN, seat, shares, voided]) =>
      ({
        id: vid(2, n),
        check_id: vid(1, checkN),
        seat,
        share_check_ids: shares.map((c) => vid(1, c)),
        void: voided ? { at: '2026-12-28T00:00:00Z' } : null,
      }) as unknown as OrderLine,
  );
  const payments = spec.payments.map(
    ([checkN, reversed], i) =>
      ({
        id: vid(6, i + 1),
        check_id: vid(1, checkN),
        reversal: reversed ? { at: '2026-12-28T00:00:00Z' } : null,
      }) as unknown as Payment,
  );
  return {
    status: spec.status,
    split_mode: spec.split,
    checks,
    lines,
    payments,
  } as unknown as Order;
}

describe('Dividir after a cobro, the shared vectors (#2018)', () => {
  for (const each of VECTORS.regroup) {
    it(each.name, () => {
      const byLine = (map: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(map).map(([n, v]) => [vid(2, Number(n)), v]));
      const found = regroupPlan(
        docOf(each.order),
        each.choice.count,
        byLine(each.choice.place) as Record<string, number>,
        byLine(each.choice.share) as Record<string, number[]>,
      );
      expect(found.refused).toBe(each.expect.refused);
      expect(found.seq).toBe(each.expect.check);
      expect(found.count).toBe(each.expect.count);
      expect(Object.fromEntries(found.places)).toEqual(byLine(each.expect.places));
    });
  }
});

describe('A dish al centro, the shared vectors (#2018)', () => {
  for (const each of VECTORS.center) {
    it(each.name, () => {
      expect(centerChecks(docOf(each.order))).toEqual(each.expect.map((n) => vid(1, n)));
    });
  }
});
