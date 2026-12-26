import { readFileSync } from 'node:fs';
import type { Order, OrderLine } from '@tamal/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Corte, carriedOnce } from './corteVoids';
import { stableIdSync } from './stableIdSync';

/**
 * #1565 item 1: a carry reads only the take-offs of its own key and version, so a forged bill
 * full of decoys of one dish costs it nothing (server `test_corte_carry_tie_1565.py`). Counted,
 * not timed: how many take-offs the corte weighs against a carry (`Corte.backs`).
 */
const VECTORS = new URL(
  '../../../../packages/api-contracts/vectors/shift_report.json',
  import.meta.url,
);
const cases = (
  JSON.parse(readFileSync(VECTORS, 'utf-8')) as { cases: { name: string; orders: Order[] }[] }
).cases;
const N = 60;
const uuid = (kind: number, n: number): string =>
  `00000000-0000-4000-8000-${(kind * 1_000_000 + n).toString(16).padStart(12, '0')}`;
const earlier = (iso: string, seconds: number): string =>
  new Date(Date.parse(iso) - seconds * 1000).toISOString();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the corte carry tie with forged decoys (#1565 item 1)', () => {
  it('weighs a few take-offs per carry, never carries times decoys', () => {
    const once = cases.find((c) => c.name === 'carried_take_off_once');
    if (once === undefined) throw new Error('missing vector carried_take_off_once');
    const [a, c] = once.orders as [Order, Order];
    const taken = (c.lines ?? []).find((x) => x.void != null);
    const carry = (a.lines ?? []).find((x) => x.void != null);
    const fold = (a.events ?? []).find((e) => e.kind === 'merged_in' && e.data?.copy_of != null);
    if (taken?.void == null || carry === undefined || fold === undefined) {
      throw new Error('unexpected vector');
    }
    const off = taken.void;
    const decoys: OrderLine[] = Array.from({ length: N }, (_, i) => ({
      ...taken,
      id: uuid(5, i),
      void: { ...off, at: earlier(off.at, 10) },
    }));
    const versions = Array.from({ length: N }, (_, i) => uuid(6, i));
    const carries = versions.map((w) => ({ ...carry, id: stableIdSync('line', w, a.id) }));
    const named = {
      ...fold,
      id: uuid(7, 999),
      data: {
        ...fold.data,
        copy_of: versions.map((w, i) => ({ copy: carries[i]?.id, dish: w, line: w })),
      },
    };
    const forgedC = { ...c, lines: [...(c.lines ?? []), ...decoys] };
    const forgedA = {
      ...a,
      lines: [...(a.lines ?? []), ...carries],
      events: [...(a.events ?? []), named],
    } as Order;
    const backs = vi.spyOn(Corte.prototype, 'backs');
    expect(carriedOnce([forgedA, forgedC])).toEqual(new Set([`${a.id}|${carry.id}`]));
    expect(backs.mock.calls.length).toBeLessThanOrEqual(2 * (N + 1));
  });
});
