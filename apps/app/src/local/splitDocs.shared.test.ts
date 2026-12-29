import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, PosError, replaceLine } from './orderDocs';
import { addPayment } from './paymentDocs';
import { currentShares, splitByItem, splitEqual, unsplit } from './splitDocs';

/**
 * #1618 (proposed, recommended default, waiter loop r13): in "Por platillo" a dish can be shared
 * by two or more checks in equal parts; the money rules divide it, the first check by `seq`
 * taking the leftover centavos.
 */
const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });

/** A taco ($25.00) and a gringa ($65.00). */
function ninety() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0002', table: { id: id(402), label: '2' } },
    ana(),
  );
  return addLine(addLine(empty, { item: PASTOR }, ana(1)), { item: GRINGA }, ana(2));
}

const dues = (order: ReturnType<typeof ninety>) =>
  [...order.checks].sort((a, b) => a.seq - b.seq).map((check) => check.totals.total);

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'none';
}

function shareGringa(checks: number, seqs: number[], offset = 10) {
  const order = ninety();
  const [taco, gringa] = order.lines ?? [];
  return {
    order,
    taco: taco?.id ?? '',
    gringa: gringa?.id ?? '',
    split: splitByItem(
      order,
      checks,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', seqs[0] ?? 1],
      ]),
      ana(offset),
      new Map([[gringa?.id ?? '', seqs]]),
    ),
  };
}

describe('a dish shared by checks (#1618)', () => {
  it('splits the gringa between checks 1 and 2 and the checks add up', () => {
    const { split, gringa } = shareGringa(2, [1, 2]);
    expect(split.split_mode).toBe('by_item');
    expect(dues(split)).toEqual([2500 + 3250, 3250]);
    const line = split.lines?.find((l) => l.id === gringa);
    const [one, two] = [...split.checks].sort((a, b) => a.seq - b.seq);
    expect(line?.check_id).toBe(one?.id);
    expect(line?.share_check_ids).toEqual([one?.id, two?.id].sort());
    expect(line?.changed_at?.check).toBeTruthy();
    expect(currentShares(split)).toEqual({ [gringa]: [1, 2] });
    expect(totalsMatch(split)).toBe(true);
  });

  it('splits it 3 ways with the leftover centavo on the first check', () => {
    const { split } = shareGringa(3, [1, 2, 3]);
    expect(dues(split)).toEqual([2500 + 2167, 2167, 2166]);
    expect(dues(split).reduce((a, b) => a + b, 0)).toBe(split.totals.total);
  });

  it('gives the leftover centavo to the first check that shares it, not to check 1', () => {
    const { split, gringa } = shareGringa(3, [3, 2]);
    expect(dues(split)).toEqual([2500, 3250, 3250]);
    const [, two] = [...split.checks].sort((a, b) => a.seq - b.seq);
    expect(split.lines?.find((l) => l.id === gringa)?.check_id).toBe(two?.id);
  });

  it('refuses a share with one check, or with a check the split does not have', () => {
    expect(refusal(() => shareGringa(2, [2]))).toBe('line_without_check');
    expect(refusal(() => shareGringa(2, [1, 3]))).toBe('line_without_check');
  });

  it('counts a shared dish on every check it is on, so no check is empty', () => {
    const order = ninety();
    const [taco, gringa] = order.lines ?? [];
    const split = splitByItem(
      order,
      2,
      new Map([
        [taco?.id ?? '', 1],
        [gringa?.id ?? '', 1],
      ]),
      ana(10),
      new Map([[gringa?.id ?? '', [1, 2]]]),
    );
    expect(dues(split)).toEqual([5750, 3250]);
  });

  // #2018: after a cobro the split may change, but never a dish shared with the paid check.
  it('cannot change the share of a dish shared with a paid check', () => {
    const { split, taco, gringa } = shareGringa(2, [1, 2]);
    const [one] = [...split.checks].sort((a, b) => a.seq - b.seq);
    const paid = addPayment(
      split,
      { checkId: one?.id ?? '', method: 'cash', amount: 5750, tip: 0, tendered: 5750 },
      ana(20),
      id(700),
    );
    expect(
      refusal(() =>
        splitByItem(
          paid,
          2,
          new Map([
            [taco, 1],
            [gringa, 2],
          ]),
          ana(30),
        ),
      ),
    ).toBe('regroup_line_paid');
  });

  it('ends the share, with a newer clock, when the bill is split another way', () => {
    const { split, gringa } = shareGringa(2, [1, 2]);
    const before = split.lines?.find((l) => l.id === gringa)?.changed_at?.check ?? '';
    for (const again of [splitEqual(split, 2, ana(40)), unsplit(split, ana(40))]) {
      const line = again.lines?.find((l) => l.id === gringa);
      expect(line?.share_check_ids ?? []).toEqual([]);
      expect(Date.parse(line?.changed_at?.check ?? '')).toBeGreaterThan(Date.parse(before));
    }
  });

  it('keeps a shared dish shared when a waiter changes it before it is sent', () => {
    const { split, gringa } = shareGringa(2, [1, 2]);
    const changed = replaceLine(split, gringa, { item: GRINGA, qty: 2 }, ana(50));
    const now = changed.lines?.find((l) => l.replaces_line_id === gringa);
    expect(now?.share_check_ids).toEqual(
      split.lines?.find((l) => l.id === gringa)?.share_check_ids,
    );
    expect(dues(changed)).toEqual([2500 + 6500, 6500]);
  });
});
