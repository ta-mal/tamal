import { describe, expect, it } from 'vitest';
import { computeOrder, lineShares, MoneyError, tipSuggestions } from './index';
import { check, line, order, pay } from './testing/build';

/**
 * #1618 (proposed, recommended default): a dish shared by checks in equal parts, the checks by
 * `seq` and the first taking the leftover centavos, as `tamal_contracts.money` (the shared
 * vectors `shared_dish_*` hold the same numbers for both).
 */
describe('a dish shared by checks (#1618)', () => {
  const c = (n: number) => check(n).id;
  const shared = (n: number, price: number, checks: number[], rate = '0') => ({
    ...line(n, price),
    tax_rate: rate as never,
    check_id: c(checks[0] ?? 1),
    share_check_ids: checks.map(c),
  });
  const byItem = (lines: ReturnType<typeof line>[], checks: number) =>
    order(lines, {
      split: 'by_item',
      checks: Array.from({ length: checks }, (_, i) => check(i + 1)),
    });
  const totals = (o: ReturnType<typeof order>) =>
    [...o.checks].sort((a, b) => a.seq - b.seq).map((x) => x.totals.total);

  it('splits a dish 2 ways with the odd centavo on the first check', () => {
    const done = computeOrder(byItem([shared(1, 9001, [1, 2])], 2));
    expect(totals(done)).toEqual([4501, 4500]);
    const [botana] = done.lines ?? [];
    expect(
      botana && lineShares(botana, done.checks).map((s) => [s.part, s.parts, s.total]),
    ).toEqual([
      [1, 2, 4501],
      [2, 2, 4500],
    ]);
  });

  it('splits a dish 3 ways, both leftover centavos on the first, and adds up exactly', () => {
    const done = computeOrder(byItem([shared(1, 10000, [1, 2, 3], '0.16')], 3));
    expect(totals(done)).toEqual([3334, 3333, 3333]);
    expect([...done.checks].sort((a, b) => a.seq - b.seq).map((x) => x.totals.tax)).toEqual([
      460, 460, 459,
    ]);
    expect(totals(done).reduce((a, b) => a + b, 0)).toBe(done.totals.total);
  });

  it('keeps tips and payments on their check', () => {
    const done = computeOrder(
      order([shared(1, 9001, [1, 2])], {
        split: 'by_item',
        checks: [check(1), check(2)],
        payments: [pay(1, 1, 'card', 4501, { tip: 450 })],
      }),
    );
    const [one, two] = [...done.checks].sort((a, b) => a.seq - b.seq);
    expect(one).toBeDefined();
    if (one === undefined) return;
    expect(tipSuggestions(one.totals.total, ['10'] as never)[0]?.amount).toBe(450);
    expect([one.status, one.totals.tip, two?.status, two?.totals.due]).toEqual([
      'paid',
      450,
      'open',
      4500,
    ]);
  });

  it('refuses a share the server refuses', () => {
    const one = { ...shared(1, 100, [1, 2]), share_check_ids: [c(1)] };
    expect(() => computeOrder(byItem([one], 2))).toThrow(MoneyError);
    const notOwn = { ...shared(1, 100, [2, 3]), check_id: c(1) };
    expect(() => computeOrder(byItem([notOwn], 3))).toThrow(MoneyError);
    const twice = { ...shared(1, 100, [1, 2]), share_check_ids: [c(1), c(1), c(2)] };
    expect(() => computeOrder(byItem([twice], 2))).toThrow(MoneyError);
    expect(() => computeOrder(byItem([shared(1, 100, [1, 9])], 2))).toThrow(MoneyError);
  });
});
