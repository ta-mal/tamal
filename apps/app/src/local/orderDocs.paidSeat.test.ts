import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { moveStranded } from './foldRescue';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder, removeLine, replaceLine } from './orderDocs';
import { addPayment } from './paymentDocs';
import { splitBySeat } from './splitDocs';

/**
 * #1369 items 3 and 7 (proposed, recommended default): in a split by seat, a dish with no seat
 * added after a check was paid goes only on the checks that are not paid, and a dish rescued from
 * a folded-away bill never reopens a paid check.
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const carlos = (offset = 0): Actor => ({ by: id(300), deviceId: id(902), now: T + offset });
const SHIFT = id(700);

const bySeq = <T extends { seq: number }>(checks: readonly T[]) =>
  [...checks].sort((a, b) => a.seq - b.seq);

/** Table 7 split by seat: a taco ($25.00) on seat 1, a gringa ($65.00) on seat 2; check 1 paid. */
function firstPaid() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0007', table: { id: id(407), label: '7' } },
    ana(),
  );
  const order = addLine(
    addLine(empty, { item: PASTOR, seat: 1 }, ana(1)),
    { item: GRINGA, seat: 2 },
    ana(2),
  );
  const split = splitBySeat(order, ana(3));
  const [one] = bySeq(split.checks);
  return addPayment(
    split,
    { checkId: one?.id ?? '', method: 'cash', amount: 2500, tip: 0, tendered: 2500 },
    ana(4),
    SHIFT,
  );
}

describe('a dish with no seat after a payment, split by seat (#1369 item 3)', () => {
  it('goes whole on the unpaid check and leaves the paid one paid', () => {
    const paid = firstPaid();
    const [one, two] = bySeq(paid.checks);
    expect(one?.status).toBe('paid');
    const more = addLine(paid, { item: AGUA }, ana(10));
    const [oneNow, twoNow] = bySeq(more.checks);
    const water = more.lines?.at(-1);
    expect(water?.check_id).toBe(two?.id);
    expect(oneNow?.status).toBe('paid');
    expect(oneNow?.totals.total).toBe(2500);
    expect(twoNow?.totals.total).toBe(6500 + 3000);
    expect((twoNow?.totals.total ?? 0) + (oneNow?.totals.total ?? 0)).toBe(more.totals.total);
    expect(totalsMatch(more)).toBe(true);
  });

  it('with nothing paid yet, still shares it between the checks', () => {
    const split = splitBySeat(
      addLine(
        addLine(
          openOrder(
            { location: LOCATION, folio: 'A-0008', table: { id: id(408), label: '8' } },
            ana(),
          ),
          { item: PASTOR, seat: 1 },
          ana(1),
        ),
        { item: GRINGA, seat: 2 },
        ana(2),
      ),
      ana(3),
    );
    const more = addLine(split, { item: AGUA }, ana(10));
    expect(more.lines?.at(-1)?.seat).toBeNull();
    expect(bySeq(more.checks).map((c) => c.totals.total)).toEqual([2500 + 1500, 6500 + 1500]);
  });
});

describe('after a payment in a split by seat, further edits (#1369 item 3)', () => {
  it('editing a shared dish added before the payment keeps it shared and works', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0009', table: { id: id(409), label: '9' } },
      ana(),
    );
    const base = addLine(
      addLine(addLine(empty, { item: PASTOR, seat: 1 }, ana(1)), { item: GRINGA, seat: 2 }, ana(2)),
      { item: AGUA },
      ana(3),
    );
    const split = splitBySeat(base, ana(4));
    const [one] = bySeq(split.checks);
    const paid = addPayment(
      split,
      { checkId: one?.id ?? '', method: 'cash', amount: 4000, tip: 0, tendered: 4000 },
      ana(5),
      SHIFT,
    );
    const water = paid.lines?.find((l) => l.name === AGUA.name);
    const edited = replaceLine(paid, water?.id ?? '', { item: AGUA, note: 'sin hielo' }, ana(10));
    expect(edited.lines?.at(-1)?.seat).toBeNull();
    expect(edited.checks.find((c) => c.id === one?.id)?.status).toBe('paid');
    expect(totalsMatch(edited)).toBe(true);
  });

  it('refuses raising a shared dish once a check is paid, so the check is never reopened', () => {
    const paid = firstPaid();
    const water = addLine(paid, { item: AGUA }, ana(8));
    const shared = water.lines?.at(-1);
    // the dish went on the unpaid check with its seat: raising it is fine and stays there
    const more = replaceLine(water, shared?.id ?? '', { item: AGUA, qty: 2 }, ana(9));
    expect(bySeq(more.checks)[0]?.status).toBe('paid');
    // a dish that is still shared (added before the payment) cannot be raised
    const base = openOrder(
      { location: LOCATION, folio: 'A-0011', table: { id: id(411), label: '11' } },
      ana(),
    );
    const sharedFirst = splitBySeat(
      addLine(
        addLine(
          addLine(base, { item: PASTOR, seat: 1 }, ana(1)),
          { item: GRINGA, seat: 2 },
          ana(2),
        ),
        { item: AGUA },
        ana(3),
      ),
      ana(4),
    );
    const [one] = bySeq(sharedFirst.checks);
    const settled = addPayment(
      sharedFirst,
      { checkId: one?.id ?? '', method: 'cash', amount: 4000, tip: 0, tendered: 4000 },
      ana(5),
      SHIFT,
    );
    const agua = settled.lines?.find((l) => l.name === AGUA.name);
    expect(() => replaceLine(settled, agua?.id ?? '', { item: AGUA, qty: 2 }, ana(10))).toThrow(
      /reopen/,
    );
  });

  it('refuses a new shared dish when no unpaid check has a seated dish, and a merge tap too', () => {
    const paid = firstPaid();
    const [, two] = bySeq(paid.checks);
    const gringa = paid.lines?.find((l) => l.check_id === two?.id);
    const bare = removeLine(paid, gringa?.id ?? '', ana(6));
    expect(() => addLine(bare, { item: AGUA }, ana(10))).toThrow(/reopen/);
    // a tap that merges into the shared dish before it was sent is a raise of it
    const settled = firstPaid();
    const shared = addLine(settled, { item: AGUA, seat: 2 }, ana(8));
    expect(() => addLine(shared, { item: AGUA }, ana(9))).not.toThrow();
  });

  it('adds a dish with a seat to an unpaid check after a payment, the paid check staying paid', () => {
    const paid = firstPaid();
    const more = addLine(paid, { item: GRINGA, seat: 2 }, ana(10));
    expect(bySeq(more.checks)[0]?.status).toBe('paid');
  });

  it('looks at the next unpaid check when the first has no seated dish left', () => {
    const empty = openOrder(
      { location: LOCATION, folio: 'A-0010', table: { id: id(410), label: '10' } },
      ana(),
    );
    const three = addLine(
      addLine(addLine(empty, { item: PASTOR, seat: 1 }, ana(1)), { item: PASTOR, seat: 2 }, ana(2)),
      { item: GRINGA, seat: 3 },
      ana(3),
    );
    const split = splitBySeat(three, ana(4));
    const [one, two, thirdCheck] = bySeq(split.checks);
    const paid = addPayment(
      split,
      { checkId: one?.id ?? '', method: 'cash', amount: 2500, tip: 0, tendered: 2500 },
      ana(5),
      SHIFT,
    );
    const taco2 = paid.lines?.find((l) => l.check_id === two?.id);
    const emptied = removeLine(paid, taco2?.id ?? '', ana(6));
    const more = addLine(emptied, { item: AGUA }, ana(10));
    const water = more.lines?.at(-1);
    expect(water?.check_id).toBe(thirdCheck?.id);
    expect(water?.seat).toBe(3);
    expect(more.checks.find((c) => c.id === one?.id)?.status).toBe('paid');
  });
});

describe('a rescued dish never reopens a paid check (#1369 item 7)', () => {
  it('puts a rescued dish with no seat on the first unpaid check', () => {
    const target = firstPaid();
    const [, two] = bySeq(target.checks);
    const source = addLine(
      openOrder(
        { location: LOCATION, folio: 'C-0001', table: { id: id(407), label: '7' } },
        carlos(),
      ),
      { item: AGUA },
      carlos(1),
    );
    const moved = moveStranded(source, target, source.lines ?? [], carlos(10)).target;
    const copy = moved.lines?.at(-1);
    expect(copy?.check_id).toBe(two?.id);
    const [oneNow] = bySeq(moved.checks);
    expect(oneNow?.status).toBe('paid');
    expect(oneNow?.totals.total).toBe(2500);
    expect(totalsMatch(moved)).toBe(true);
  });
});
