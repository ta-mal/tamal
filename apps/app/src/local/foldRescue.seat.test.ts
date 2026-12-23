import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { moveStranded } from './foldRescue';
import { AGUA, GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder } from './orderDocs';
import { splitBySeat } from './splitDocs';

/**
 * #1268 x #1289: a dish rescued from a folded-away bill onto a bill split by seat goes on its
 * seat's check, like any new dish with a seat; one with no seat, or with a seat the split has no
 * check for, goes on the first check.
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-13T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const carlos = (offset = 0): Actor => ({ by: id(300), deviceId: id(902), now: T + offset });

/** Table 7 split by seat: a taco on seat 1, a taco on seat 2. */
function splitTable() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0007', table: { id: id(407), label: '7' } },
    ana(),
  );
  const order = addLine(
    addLine(empty, { item: PASTOR, seat: 1 }, ana(1)),
    { item: PASTOR, seat: 2 },
    ana(2),
  );
  return splitBySeat(order, ana(3));
}

/** The bill another tablet made, with a gringa on `seat` and a water nobody sat for. */
function stranded(seat: number) {
  const empty = openOrder(
    { location: LOCATION, folio: 'C-0001', table: { id: id(407), label: '7' } },
    carlos(),
  );
  return addLine(addLine(empty, { item: GRINGA, seat }, carlos(1)), { item: AGUA }, carlos(2));
}

const bySeq = <T extends { seq: number }>(checks: readonly T[]) =>
  [...checks].sort((a, b) => a.seq - b.seq);

describe('rescued dishes on a bill split by seat (#1268, #1289)', () => {
  it("puts a rescued dish with a seat on that seat's check, not on seat 1's", () => {
    const target = splitTable();
    const source = stranded(2);
    const [first, second] = bySeq(target.checks);
    if (!first || !second) throw new Error('no checks');
    const moved = moveStranded(source, target, source.lines ?? [], carlos(10)).target;
    const copies = (moved.lines ?? []).slice((target.lines ?? []).length);
    const gringa = copies.find((line) => line.name === GRINGA.name);
    const agua = copies.find((line) => line.name === AGUA.name);
    expect(gringa?.check_id).toBe(second.id);
    expect(agua?.check_id).toBe(first.id);
    // seat 2 pays its taco, the gringa and half the water; seat 1 its taco and the other half
    const [one, two] = bySeq(moved.checks);
    expect(two?.totals.total).toBe(2500 + 6500 + 1500);
    expect(one?.totals.total).toBe(2500 + 1500);
    expect(totalsMatch(moved)).toBe(true);
  });

  it('puts a rescued dish on a seat the split has no check for on the first check', () => {
    const target = splitTable();
    const source = stranded(3);
    const [first] = bySeq(target.checks);
    const moved = moveStranded(source, target, source.lines ?? [], carlos(10)).target;
    const copies = (moved.lines ?? []).slice((target.lines ?? []).length);
    expect(copies.map((line) => line.check_id)).toEqual([first?.id, first?.id]);
  });
});
