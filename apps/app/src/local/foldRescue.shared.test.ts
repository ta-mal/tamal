import { totalsMatch } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { moveStranded } from './foldRescue';
import { GRINGA, id, LOCATION_ID, PASTOR } from './fixtures.testing';
import { type Actor, addLine, openOrder } from './orderDocs';
import { splitByItem } from './splitDocs';

/**
 * #1618 x #1268: a dish shared by two checks of a bill another tablet folded away is rescued onto
 * the open bill unshared, on the check a new dish goes to. Its shares name the folded bill's
 * checks, which the open bill does not have: kept, the bill would not compute and the sweep
 * would stop, leaving that dish and every one after it unbilled.
 */

const LOCATION = { id: LOCATION_ID, timezone: 'America/Mexico_City', business_day_cutoff: '04:00' };
const T = Date.parse('2026-12-26T18:00:00Z');
const ana = (offset = 0): Actor => ({ by: id(300), deviceId: id(900), now: T + offset });
const carlos = (offset = 0): Actor => ({ by: id(300), deviceId: id(902), now: T + offset });

/** The open bill of table 7: one taco. */
function openTable() {
  const empty = openOrder(
    { location: LOCATION, folio: 'A-0007', table: { id: id(407), label: '7' } },
    ana(),
  );
  return addLine(empty, { item: PASTOR }, ana(1));
}

/** The bill another tablet made and split by dish: a taco on check 1, a gringa both checks share. */
function stranded() {
  const empty = openOrder(
    { location: LOCATION, folio: 'C-0001', table: { id: id(407), label: '7' } },
    carlos(),
  );
  const order = addLine(addLine(empty, { item: PASTOR }, carlos(1)), { item: GRINGA }, carlos(2));
  const [taco, gringa] = order.lines ?? [];
  if (!taco || !gringa) throw new Error('no lines');
  return splitByItem(
    order,
    2,
    new Map([
      [taco.id, 1],
      [gringa.id, 1],
    ]),
    carlos(3),
    new Map([[gringa.id, [1, 2]]]),
  );
}

describe('a shared dish rescued from a folded-away bill (#1618)', () => {
  it('goes onto the open bill unshared, and the bill computes', () => {
    const source = stranded();
    const gringa = (source.lines ?? []).find((line) => line.name === GRINGA.name);
    expect(gringa?.share_check_ids).toHaveLength(2);
    const target = openTable();
    const moved = moveStranded(source, target, source.lines ?? [], carlos(10)).target;
    const copies = (moved.lines ?? []).slice((target.lines ?? []).length);
    expect(copies).toHaveLength(2);
    for (const copy of copies) expect(copy.share_check_ids ?? []).toEqual([]);
    expect(moved.totals.total).toBe(2500 + 2500 + 6500);
    expect(totalsMatch(moved)).toBe(true);
  });
});
