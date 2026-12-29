import type { Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { originCheckName } from '../modules/pos/order/origins';
import { payTarget } from '../modules/pos/order/payTarget';
import { live, sheet, tablet, totalsOf } from './byOrigin.testing';
import { GRINGA, id, PASTOR } from './fixtures.testing';
import { type Origins, originSplit } from './lineOrigins';

/**
 * #1625 (proposed, recommended default): after a join, "Por mesa de origen" shares what was asked
 * for after it ("Compartido") by every table's check in equal parts, with #1618's shared dish (the
 * first check by number takes the leftover centavo); the waiter can still move or unshare it in
 * "Por platillo". #1641: sharing a dish after the split by table keeps the "Mesa N" names. Read on
 * a real local database, joined by the tablet's own join, with a fixed clock.
 */

const names = (order: Order, origins: Origins) =>
  [...order.checks]
    .sort((a, b) => a.seq - b.seq)
    .map((check) => originCheckName(order, origins, check));

describe('Por mesa de origen shares what came after the join (#1625)', () => {
  it('splits a dish asked for after the join in equal parts; the chip says so and stays lit', async () => {
    const { commands, add, read, originsOf, birthday } = await tablet();
    const joinedId = await birthday();
    await add(joinedId, id(401), GRINGA.id);
    const joined = await read(joinedId);
    const origins = await originsOf(joined);
    const markup = sheet(joined, origins);
    expect(markup).toContain('Mesa 1 · Mesa 2 · lo compartido se divide entre las mesas');
    expect(markup).not.toContain('va en Mesa 1');

    const split = originSplit(joined, new Map(), origins);
    if (split === null) throw new Error('no split by table');
    const after = split.shared[0] ?? '';
    expect(split.shares).toEqual({ [after]: [1, 2] });
    // What OrderScreen saves on the tap: the placement and the shares.
    const done = await commands.splitByItem(joined.id, split.count, split.placement, split.shares);
    // The gringa after the join ($65.00): $32.50 on each table's check.
    expect(totalsOf(done)).toEqual([2500 + 3250, 13000 + 3250]);
    expect(totalsOf(done).reduce((a, b) => a + b, 0)).toBe(done.totals.total);
    const shared = live(done).find((line) => line.id === after);
    expect(shared?.share_check_ids).toHaveLength(2);

    const now = await originsOf(done);
    expect(names(done, now)).toEqual(['Mesa 1', 'Mesa 2']);
    expect(payTarget(done, now)).toEqual({ due: 5750, part: 'Mesa 1' });
    // Opened again: the chip is lit (a tap closes the sheet), the row reads "½ en cada cuenta",
    // and the preview names the checks by table.
    const again = sheet(done, now);
    expect(again).toMatch(/aria-pressed="true"[^>]*>Por mesa de origen/);
    expect(again).toContain('½ en cada cuenta');
    expect(again).toMatch(/>Mesa 1<\/span>.*>Mesa 2<\/span>/s);
    expect(again).not.toContain('<span>Cuenta 1</span>');
  });

  it('a chained join of three tables shares it in thirds, the first check takes the centavo', async () => {
    const { commands, open, add, read, originsOf } = await tablet();
    const mesa1 = await open(id(401), PASTOR.id, 1);
    const mesa2 = await open(id(402), GRINGA.id, 2);
    const mesa3 = await open(id(403), PASTOR.id, 3);
    await commands.mergeOrders(mesa3.id, mesa2.id);
    await commands.mergeOrders(mesa2.id, mesa1.id);
    await add(mesa1.id, id(401), PASTOR.id);
    const joined = await read(mesa1.id);
    const origins = await originsOf(joined);
    expect(sheet(joined, origins)).toContain(
      'Mesa 1 · Mesa 2 · Mesa 3 · lo compartido se divide entre las mesas',
    );
    const split = originSplit(joined, new Map(), origins);
    if (split === null) throw new Error('no split by table');
    expect(Object.values(split.shares)).toEqual([[1, 2, 3]]);
    const done = await commands.splitByItem(joined.id, split.count, split.placement, split.shares);
    // The taco after the join ($25.00) in three: $8.34, $8.33, $8.33.
    expect(totalsOf(done)).toEqual([2500 + 834, 13000 + 833, 7500 + 833]);
    expect(totalsOf(done).reduce((a, b) => a + b, 0)).toBe(done.totals.total);
    expect(names(done, await originsOf(done))).toEqual(['Mesa 1', 'Mesa 2', 'Mesa 3']);
  });

  it('the waiter can still move or unshare a Compartido dish; the chip then re-splits', async () => {
    const { commands, add, read, originsOf, birthday } = await tablet();
    const joinedId = await birthday();
    await add(joinedId, id(401), GRINGA.id);
    const joined = await read(joinedId);
    const split = originSplit(joined, new Map(), await originsOf(joined));
    if (split === null) throw new Error('no split by table');
    const after = split.shared[0] ?? '';
    const done = await commands.splitByItem(joined.id, split.count, split.placement, split.shares);

    // Moved to Mesa 2's check alone: Mesa 2 pays it whole, the names stay.
    const moved = await commands.splitByItem(done.id, 2, { ...split.placement, [after]: 2 }, {});
    expect(totalsOf(moved)).toEqual([2500, 13000 + 6500]);
    const movedOrigins = await originsOf(moved);
    expect(names(moved, movedOrigins)).toEqual(['Mesa 1', 'Mesa 2']);
    expect(sheet(moved, movedOrigins)).toMatch(/aria-pressed="false"[^>]*>Por mesa de origen/);

    // Unshared onto Mesa 1's check: Mesa 1 pays it whole.
    const unshared = await commands.splitByItem(moved.id, 2, split.placement, {});
    expect(totalsOf(unshared)).toEqual([2500 + 6500, 13000]);
    expect(live(unshared).every((line) => (line.share_check_ids ?? []).length === 0)).toBe(true);

    // A tap on "Por mesa de origen" shares it again.
    const again = originSplit(unshared, new Map(), await originsOf(unshared));
    const back = await commands.splitByItem(
      unshared.id,
      again?.count ?? 0,
      again?.placement ?? {},
      again?.shares ?? {},
    );
    expect(totalsOf(back)).toEqual([2500 + 3250, 13000 + 3250]);
  });

  // #2018: after a cobro the dishes not paid may regroup, but a dish shared with the paid table
  // never moves, and "Por mesa de origen" (it would split everything again) is not offered.
  it('a payment taken fixes what it paid: the shared dish stays, and the chip is not offered', async () => {
    const { commands, add, read, originsOf, birthday } = await tablet();
    const joinedId = await birthday();
    await add(joinedId, id(401), GRINGA.id);
    const joined = await read(joinedId);
    const split = originSplit(joined, new Map(), await originsOf(joined));
    if (split === null) throw new Error('no split by table');
    const done = await commands.splitByItem(joined.id, split.count, split.placement, split.shares);
    const two = [...done.checks].sort((a, b) => a.seq - b.seq)[1];
    await commands.pay(done.id, { checkId: two?.id ?? '', method: 'card', amount: 16250, tip: 0 });
    const paid = await read(done.id);
    await expect(
      commands.splitByItem(paid.id, 2, { ...split.placement, [split.shared[0] ?? '']: 1 }, {}),
    ).rejects.toMatchObject({ code: 'regroup_line_paid' });
    const markup = sheet(paid, await originsOf(paid));
    expect(markup).not.toContain('Por mesa de origen');
    expect(totalsOf(await read(done.id))).toEqual([2500 + 3250, 13000 + 3250]);
  });
});

describe('a dish shared after the split by table keeps the Mesa names (#1641)', () => {
  it('sharing a Mesa 2 dish with Mesa 1 still reads "Mesa 1" and "Mesa 2"', async () => {
    const { commands, open, add, read, originsOf } = await tablet();
    // Mesa 1: a taco ($25.00). Mesa 2: two gringas ($130.00) and a taco ($25.00). Joined.
    const mesa1 = await open(id(401), PASTOR.id, 1);
    const mesa2 = await open(id(402), GRINGA.id, 2);
    await add(mesa2.id, id(402), PASTOR.id);
    await commands.mergeOrders(mesa2.id, mesa1.id);
    const joined = await read(mesa1.id);
    const split = originSplit(joined, new Map(), await originsOf(joined));
    if (split === null) throw new Error('no split by table');
    const gringas = live(joined).find((line) => line.menu_item_id === GRINGA.id);
    if (gringas === undefined) throw new Error('no gringas');
    // Mesa 2's gringas shared by both checks: $65.00 each. They sit on check 1.
    const shared = await commands.splitByItem(joined.id, split.count, split.placement, {
      [gringas.id]: [1, 2],
    });
    expect(totalsOf(shared)).toEqual([2500 + 6500, 2500 + 6500]);
    const origins = await originsOf(shared);
    expect(names(shared, origins)).toEqual(['Mesa 1', 'Mesa 2']);
    expect(payTarget(shared, origins)).toEqual({ due: 9000, part: 'Mesa 1' });
    const markup = sheet(shared, origins);
    expect(markup).toMatch(/>Mesa 1<\/span>.*>Mesa 2<\/span>/s);
    expect(markup).not.toContain('<span>Cuenta 1</span>');
  });
});
