import { readFileSync } from 'node:fs';
import type { Check, Order, OrderLine, Payment } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { checkPickable, moveRefusal, newDishCheck, seatHome } from './activeCheck';

/**
 * #1737: "cuenta-activa", read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/active_check.json`, `test_active_check_1737.py`).
 */
interface Spec {
  split: Order['split_mode'];
  status: Order['status'];
  checks: number;
  out: number[];
  lines: [number, number, number | null, number[], boolean][];
  payments: [number, boolean][];
  paid_status?: number[];
}
type Ask =
  | { kind: 'pickable' }
  | { kind: 'new_dish'; picked: number | null }
  | { kind: 'seat_home'; seat: number }
  | { kind: 'move'; line: number; to: number };
interface Case {
  name: string;
  order: Spec;
  ask: Ask;
  expect: { value?: boolean; check?: number | null; refused?: string | null; paid?: number | null };
}
const CASES = (
  JSON.parse(
    readFileSync(
      new URL('../../../../packages/pos-core/tests/vectors/active_check.json', import.meta.url),
      'utf-8',
    ),
  ) as { cases: Case[] }
).cases;

const vid = (kind: number, n: number): string =>
  `00000000-0000-0000-${kind.toString(16).padStart(4, '0')}-${n.toString(16).padStart(12, '0')}`;
const checkN = (id: string | null): number | null =>
  id === null ? null : parseInt(id.split('-').at(-1) ?? '0', 16);

function docOf(spec: Spec): Order {
  const checks = Array.from(
    { length: spec.checks },
    (_, i) =>
      ({
        id: vid(1, i + 1),
        seq: i + 1,
        status: (spec.paid_status ?? []).includes(i + 1) ? 'paid' : 'open',
        in_split: !spec.out.includes(i + 1),
        equal_part: spec.split === 'equal' ? { part: i + 1, parts: spec.checks } : null,
      }) as Check,
  );
  const lines = spec.lines.map(
    ([n, check, seat, shares, voided]) =>
      ({
        id: vid(2, n),
        check_id: vid(1, check),
        seat,
        share_check_ids: shares.map((c) => vid(1, c)),
        void: voided ? { at: '2026-12-27T00:00:00Z' } : null,
      }) as unknown as OrderLine,
  );
  const payments = spec.payments.map(
    ([check, reversed], i) =>
      ({
        id: vid(6, i + 1),
        check_id: vid(1, check),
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

describe('cuenta-activa, the shared vectors (#1737)', () => {
  for (const each of CASES) {
    it(each.name, () => {
      const order = docOf(each.order);
      const { ask } = each;
      if (ask.kind === 'pickable') {
        expect(checkPickable(order)).toBe(each.expect.value);
      } else if (ask.kind === 'new_dish') {
        const picked = ask.picked === null ? null : vid(1, ask.picked);
        expect(checkN(newDishCheck(order, picked))).toBe(each.expect.check);
      } else if (ask.kind === 'seat_home') {
        expect(checkN(seatHome(order, ask.seat))).toBe(each.expect.check);
      } else {
        const found = moveRefusal(order, vid(2, ask.line), vid(1, ask.to));
        expect(found.refused).toBe(each.expect.refused);
        expect(checkN(found.paidCheck)).toBe(each.expect.paid);
      }
    });
  }
});
