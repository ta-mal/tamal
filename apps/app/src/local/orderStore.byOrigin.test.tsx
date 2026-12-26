import { describe, expect, it } from 'vitest';
import { dishOriginText, originCheckName, roundOriginText } from '../modules/pos/order/origins';
import { payTarget } from '../modules/pos/order/payTarget';
import { live, sheet, tablet } from './byOrigin.testing';
import { GRINGA, id, PASTOR } from './fixtures.testing';
import { originSplit } from './lineOrigins';

/**
 * #1621 (waiter loop r14): Mesa 1 and Mesa 2 join for a birthday; Mesa 2 leaves early and pays its
 * own dishes. After the join every dish says which table it came from, Dividir cuenta offers "Por
 * mesa de origen" (one check per table, what came after the join shared), and its checks read
 * "Mesa 1" and "Mesa 2" in Cobrar. Read on a real local database, joined by the tablet's own join.
 * What came after the join, shared in equal parts (#1625): `orderStore.byOriginShared.test.tsx`.
 */

describe('after a join, each dish says which table it came from (#1621)', () => {
  it('labels Mesa 1 and Mesa 2 dishes, and a dish asked for after the join is shared', async () => {
    const { add, read, originsOf, birthday } = await tablet();
    const joined = await read(await birthday());
    const origins = await originsOf(joined);
    const [own, copy] = live(joined);
    expect(dishOriginText(origins, own?.id ?? '')).toBe('De Mesa 1');
    expect(dishOriginText(origins, copy?.id ?? '')).toBe('De Mesa 2');
    expect(roundOriginText(origins, [copy?.id ?? ''])).toBe('de Mesa 2');

    const later = await add(joined.id, id(401), PASTOR.id);
    const after = await originsOf(later);
    const added = live(later).at(-1)?.id ?? '';
    expect(dishOriginText(after, added)).toBe('Compartido');
    expect(roundOriginText(after, [added])).toBe('compartida');
  });

  it('a bill that joined no other table says nothing', async () => {
    const { open, originsOf } = await tablet();
    const alone = await open(id(401), PASTOR.id, 1);
    const origins = await originsOf(alone);
    expect(dishOriginText(origins, alone.lines?.[0]?.id ?? '')).toBeNull();
    expect(sheet(alone, origins)).not.toContain('Por mesa de origen');
  });

  it('a chained join names the table each dish was rung at', async () => {
    const { commands, open, read, originsOf } = await tablet();
    const mesa1 = await open(id(401), PASTOR.id, 1);
    const mesa2 = await open(id(402), GRINGA.id, 2);
    const mesa3 = await open(id(403), PASTOR.id, 3);
    await commands.mergeOrders(mesa3.id, mesa2.id);
    await commands.mergeOrders(mesa2.id, mesa1.id);
    const joined = await read(mesa1.id);
    const origins = await originsOf(joined);
    const words = live(joined).map(
      (line) => `${line.qty} ${dishOriginText(origins, line.id) ?? ''}`,
    );
    expect(words.sort()).toEqual(['1 De Mesa 1', '2 De Mesa 2', '3 De Mesa 3']);
  });
});

describe('Dividir cuenta: Por mesa de origen (#1621)', () => {
  it('splits by table in one tap: each table its own dishes, exact to the centavo', async () => {
    const { commands, read, originsOf, birthday } = await tablet();
    const joined = await read(await birthday());
    const origins = await originsOf(joined);
    const markup = sheet(joined, origins);
    expect(markup).toContain('Por mesa de origen');
    expect(markup).toContain('Mesa 1 · Mesa 2');
    expect(markup).not.toContain('lo pedido después');

    const split = originSplit(joined, new Map(), origins);
    expect(split?.count).toBe(2);
    const done = await commands.splitByItem(joined.id, split?.count ?? 0, split?.placement ?? {});
    const checks = [...done.checks].sort((a, b) => a.seq - b.seq);
    expect(checks.map((check) => check.totals.total)).toEqual([2500, 13000]);
    expect(checks.reduce((sum, check) => sum + check.totals.total, 0)).toBe(done.totals.total);
    const after = await originsOf(done);
    expect(checks.map((check) => originCheckName(done, after, check))).toEqual([
      'Mesa 1',
      'Mesa 2',
    ]);
    // The chip is lit while the split stands as it is, and the preview names the checks by table.
    const again = sheet(done, after);
    expect(again).toMatch(/aria-pressed="true"[^>]*>Por mesa de origen/);
    expect(again).toMatch(/>Mesa 1<\/span>.*>Mesa 2<\/span>/s);
    expect(again).not.toContain('<span>Cuenta 1</span>');
    // Cobrar on the order names the check it opens on.
    expect(payTarget(done, after)).toEqual({ due: 2500, part: 'Mesa 1' });
  });

  it('#1618: a dish shared across the table checks splits in parts; the chip then re-splits', async () => {
    const { commands, read, originsOf, birthday } = await tablet();
    const joined = await read(await birthday());
    const split = originSplit(joined, new Map(), await originsOf(joined));
    if (split === null) throw new Error('no split by table');
    const taco = live(joined).find((line) => line.menu_item_id === PASTOR.id);
    if (taco === undefined) throw new Error('no taco');
    // Mesa 1 shares its taco ($25.00) with Mesa 2: $12.50 each; the gringas stay Mesa 2's. The
    // taco still sits on Mesa 1's check (the first that shares it), as the split by table put it.
    const shared = await commands.splitByItem(joined.id, split.count, split.placement, {
      [taco.id]: [1, 2],
    });
    const checks = [...shared.checks].sort((a, b) => a.seq - b.seq);
    expect(checks.map((check) => check.totals.total)).toEqual([1250, 13000 + 1250]);
    const origins = await originsOf(shared);
    const markup = sheet(shared, origins);
    // The dish still says where it came from, and "Por mesa de origen" is not lit: the split no
    // longer stands as it put it, so a tap splits by table again instead of closing the sheet.
    expect(markup).toContain('De Mesa 1');
    expect(markup).toMatch(/aria-pressed="false"[^>]*>Por mesa de origen/);
    const again = originSplit(shared, new Map(), origins);
    const back = await commands.splitByItem(shared.id, again?.count ?? 0, again?.placement ?? {});
    const backChecks = [...back.checks].sort((a, b) => a.seq - b.seq);
    expect(backChecks.map((check) => check.totals.total)).toEqual([2500, 13000]);
    expect(live(back).every((line) => (line.share_check_ids ?? []).length === 0)).toBe(true);
  });

  it('respects a payment already taken: the split is fixed and the chip is not offered', async () => {
    const { commands, read, originsOf, birthday } = await tablet();
    const joined = await read(await birthday());
    await commands.pay(joined.id, {
      checkId: joined.checks[0]?.id ?? '',
      method: 'card',
      amount: 100,
      tip: 0,
    });
    const paid = await read(joined.id);
    const markup = sheet(paid, await originsOf(paid));
    expect(markup).not.toContain('Por mesa de origen');
    expect(markup).toContain('la división ya no se puede cambiar');
  });
});
