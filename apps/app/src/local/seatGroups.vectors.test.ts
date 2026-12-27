import { readFileSync } from 'node:fs';
import type { Check, Order, OrderLine, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { groupChecks } from './seatGroups';

/**
 * #1695: "Juntar cuentas", read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/seat_groups.json`, `test_seat_groups_1695.py`).
 */
interface Spec {
  split: Order['split_mode'];
  status: Order['status'];
  checks: number;
  out: number[];
  lines: [number, number, number | null, number[], boolean][];
  payments: [number, boolean][];
}
interface Case {
  name: string;
  order: Spec;
  group: number[];
  expect: { refused: string | null; paid: number | null; shares: Record<string, number[]> };
}
const CASES = (
  JSON.parse(
    readFileSync(
      new URL('../../../../packages/pos-core/tests/vectors/seat_groups.json', import.meta.url),
      'utf-8',
    ),
  ) as { cases: Case[] }
).cases;

const vid = (kind: number, n: number): string =>
  `00000000-0000-0000-${kind.toString(16).padStart(4, '0')}-${n.toString(16).padStart(12, '0')}`;

function docOf(spec: Spec): Order {
  const checks = Array.from(
    { length: spec.checks },
    (_, i) =>
      ({
        id: vid(1, i + 1),
        seq: i + 1,
        in_split: !spec.out.includes(i + 1),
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
        void: voided ? { at: '2026-12-27T00:00:00Z' } : null,
      }) as unknown as OrderLine,
  );
  const payments = spec.payments.map(
    ([checkN, reversed], i) =>
      ({
        id: vid(6, i + 1),
        check_id: vid(1, checkN),
        reversal: reversed ? { at: '2026-12-27T00:00:00Z' } : null,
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

describe('Juntar cuentas, the shared vectors (#1695)', () => {
  for (const each of CASES) {
    it(each.name, () => {
      const found = groupChecks(
        docOf(each.order),
        each.group.map((n) => vid(1, n)),
      );
      expect(found.refused).toBe(each.expect.refused);
      expect(found.paidCheck).toBe(each.expect.paid === null ? null : vid(1, each.expect.paid));
      expect(Object.fromEntries(found.shares)).toEqual(
        Object.fromEntries(
          Object.entries(each.expect.shares).map(([n, checks]) => [
            vid(2, Number(n)),
            checks.map((c) => vid(1, c)),
          ]),
        ),
      );
    });
  }
});
