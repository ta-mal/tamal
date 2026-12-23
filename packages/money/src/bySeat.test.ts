import { describe, expect, it } from 'vitest';
import { computeOrder, MoneyError } from './index';
import { check, line, order } from './testing/build';

/**
 * #1369 item 5: a split by seat needs at least two checks in the split, as the Python
 * `compute_order` (through the `Order` model) requires; without them the shared dishes would
 * drop out of every check's total.
 */
describe('computeOrder of a split by seat (#1369)', () => {
  const shared = { ...line(1, 3000), seat: null };

  it('refuses a split by seat with fewer than two checks in the split', () => {
    const one = order([shared], { split: 'by_seat', checks: [check(1)] });
    expect(() => computeOrder(one)).toThrow(MoneyError);
    const out = order([shared], {
      split: 'by_seat',
      checks: [check(1), { ...check(2), in_split: false }],
    });
    expect(() => computeOrder(out)).toThrow(MoneyError);
  });

  it('shares a dish with no seat between two checks, the extra centavo to the first', () => {
    const odd = { ...line(1, 3001), seat: null };
    const two = computeOrder(
      order([odd, { ...line(2, 1000), seat: 2, check_id: check(2).id }], {
        split: 'by_seat',
        checks: [check(1), check(2)],
      }),
    );
    const totals = [...two.checks].sort((a, b) => a.seq - b.seq).map((c) => c.totals.total);
    expect(totals).toEqual([1501, 1500 + 1000]);
    expect(totals.reduce((a, b) => a + b, 0)).toBe(two.totals.total);
  });
});
