import type { Order } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { GRINGA, id, item, LOCATION_ID } from './fixtures.testing';
import { type Actor, addLine, CENTER_PICK, openOrder, PosError } from './orderDocs';
import { addPayment, reversePayment } from './paymentDocs';
import { splitBySeat, splitByItem, splitEqual } from './splitDocs';

/**
 * #2018 (waiter loop r103): the grandparents pay their check first; a flan "al centro" is shared
 * by the checks not paid, never put whole on one; the seats left regroup by family in "Dividir"
 * and share the flan, to the centavo, while the paid check stays exactly as it was.
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-28T15:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const SHIFT = id(700);
const FLAN = item(210, 'Flan napolitano', 4501);
const cash = (checkId: string, amount: number) => ({
  checkId,
  method: 'cash' as const,
  amount,
  tip: 0,
  tendered: amount,
});

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof PosError) return error.code;
    throw error;
  }
  return 'none';
}

const bySeq = (order: Order) => [...order.checks].sort((a, b) => a.seq - b.seq);
const lineOf = (order: Order, name: string) =>
  (order.lines ?? []).find((line) => line.name === name && line.void == null);

/** Five seats, one Gringa each ($65.00), split by dish one check per seat; seat 1 paid cash. */
function table() {
  let order = openOrder(
    { location: LOCATION, folio: 'A-2018', table: { id: id(418), label: '18' } },
    ana(),
  );
  for (let seat = 1; seat <= 5; seat += 1) {
    order = addLine(order, { item: GRINGA, seat }, ana(seat));
  }
  const placement = new Map((order.lines ?? []).map((line) => [line.id, line.seat ?? 1]));
  const split = splitByItem(order, 5, placement, ana(10));
  const first = bySeq(split)[0]?.id ?? '';
  return addPayment(split, cash(first, 6500), ana(20), SHIFT);
}

describe('a dish al centro after a check was paid (#2018)', () => {
  it('is shared by every check with no payment, and the paid check stays paid', () => {
    const paid = table();
    const withFlan = addLine(paid, { item: FLAN, checkId: CENTER_PICK }, ana(30));
    const flan = lineOf(withFlan, 'Flan napolitano');
    const unpaid = bySeq(withFlan)
      .slice(1)
      .map((c) => c.id)
      .sort();
    expect(flan?.share_check_ids).toEqual(unpaid);
    expect(flan?.check_id).toBe(bySeq(withFlan)[1]?.id);
    expect(flan?.changed_at?.check).toBe(flan?.created_at);
    const checks = bySeq(withFlan);
    expect(checks[0]?.status).toBe('paid');
    expect(checks.map((c) => c.totals.total)).toEqual([6500, 7626, 7625, 7625, 7625]);
    expect(totalsMatch(withFlan)).toBe(true);
  });

  it('in a split by seat after a cobro, a dish with no seat is shared by the checks not paid', () => {
    let order = openOrder(
      { location: LOCATION, folio: 'A-2019', table: { id: id(419), label: '19' } },
      ana(),
    );
    for (let seat = 1; seat <= 3; seat += 1)
      order = addLine(order, { item: GRINGA, seat }, ana(seat));
    const split = splitBySeat(order, ana(10));
    const paid = addPayment(split, cash(bySeq(split)[0]?.id ?? '', 6500), ana(20), SHIFT);
    const withFlan = addLine(paid, { item: FLAN }, ana(30));
    const flan = lineOf(withFlan, 'Flan napolitano');
    expect(flan?.seat).toBeNull();
    expect(flan?.share_check_ids).toEqual(
      bySeq(withFlan)
        .slice(1)
        .map((c) => c.id)
        .sort(),
    );
    expect(bySeq(withFlan).map((c) => c.totals.total)).toEqual([6500, 8751, 8750]);
  });
});

describe('Dividir after a check was paid (#2018)', () => {
  it('regroups the seats left by family and shares the flan, the paid check as it was', () => {
    const paid = table();
    const withFlan = addLine(paid, { item: FLAN, checkId: CENTER_PICK }, ana(30));
    const before = bySeq(withFlan);
    const seat = (n: number) => (withFlan.lines ?? []).find((l) => l.seat === n)?.id ?? '';
    const flan = lineOf(withFlan, 'Flan napolitano')?.id ?? '';
    const placement = new Map([
      [seat(1), 1],
      [seat(2), 2],
      [seat(3), 2],
      [seat(4), 3],
      [seat(5), 3],
      [flan, 2],
    ]);
    const families = splitByItem(withFlan, 3, placement, ana(40), new Map([[flan, [2, 3]]]));
    const after = bySeq(families);
    expect(after.map((c) => c.totals.total)).toEqual([6500, 15251, 15250]);
    expect(after[0]?.id).toBe(before[0]?.id);
    expect(after[0]?.status).toBe('paid');
    expect(families.split_mode).toBe('by_item');
    const firstLine = (families.lines ?? []).find((l) => l.id === seat(1));
    expect(firstLine).toEqual((withFlan.lines ?? []).find((l) => l.id === seat(1)));
    expect(totalsMatch(families)).toBe(true);
  });

  it('never moves a paid dish, never puts one on the paid check, and an equal split stays fixed', () => {
    const paid = table();
    const seat = (n: number) => (paid.lines ?? []).find((l) => l.seat === n)?.id ?? '';
    const place = (moves: [number, number][]) =>
      new Map([
        [seat(1), 1],
        [seat(2), 2],
        [seat(3), 2],
        [seat(4), 2],
        [seat(5), 2],
        ...moves.map(([s, to]): [string, number] => [seat(s), to]),
      ]);
    expect(refusal(() => splitByItem(paid, 2, place([[1, 2]]), ana(40)))).toBe('regroup_line_paid');
    expect(refusal(() => splitByItem(paid, 2, place([[2, 1]]), ana(40)))).toBe(
      'regroup_check_paid',
    );
    expect(refusal(() => splitByItem(paid, 3, place([]), ana(40)))).toBe('empty_check');
    expect(refusal(() => splitEqual(paid, 2, ana(40)))).toBe('split_locked');
  });

  it('keeps a check whose only payment was reversed, even with no dish left (as the sheet plans)', () => {
    const paid = table();
    const payment = paid.payments?.[0]?.id ?? '';
    const back = reversePayment(
      paid,
      payment,
      { reasonCode: 'wrong_amount', authorizedBy: id(301), authorizationProof: 'proof' },
      ana(25),
    );
    const first = bySeq(back)[0];
    const seatOne = (back.lines ?? []).find((line) => line.seat === 1)?.id ?? '';
    const placement = new Map(
      (back.lines ?? []).map((line) => [line.id, line.id === seatOne ? 2 : (line.seat ?? 1)]),
    );
    const again = splitByItem(back, 5, placement, ana(40));
    const kept = bySeq(again)[0];
    expect(kept?.id).toBe(first?.id);
    expect(kept?.totals.total).toBe(0);
    expect(bySeq(again)[1]?.totals.total).toBe(13000);
    expect(again.payments).toHaveLength(1);
  });
});
