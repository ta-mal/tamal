import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { clearLocal } from './apply';
import {
  dropHeldServe,
  type HeldServe,
  LEFT_AFTER_MS,
  leftByClosedPages,
  PAGE,
  putHeldServe,
  readHeldServes,
} from './heldServes';

/** #1762: the served taps written down in the tablet's database until they are saved. */

async function tablet(persistent = true): Promise<() => Promise<LocalDb>> {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: persistent } }) as typeof memory;
  await migrate(db);
  return () => Promise.resolve(db);
}

const mark = (id: string, page: string, device = 'd1'): HeldServe => ({
  id,
  page,
  device,
  by: 'ana',
  tappedAt: 1_000,
  targets: [{ orderId: 'o1', lineIds: ['l1'], eventId: `e-${id}` }],
});

const ids = (all: readonly HeldServe[]) => all.map((h) => h.id).sort();

describe('the served taps kept on the tablet', () => {
  it('keeps, replaces by id and drops', async () => {
    const db = await tablet();
    await putHeldServe(db, mark('a', 'p'));
    await putHeldServe(db, mark('b', 'p'));
    await putHeldServe(db, { ...mark('a', 'p'), by: 'beto' });
    expect((await readHeldServes(db)).map((h) => [h.id, h.by]).sort()).toEqual([
      ['a', 'beto'],
      ['b', 'ana'],
    ]);
    await dropHeldServe(db, 'a');
    await dropHeldServe(db, 'zzz');
    expect(ids(await readHeldServes(db))).toEqual(['b']);
  });

  it('refuses to write one down in a window that keeps no data', async () => {
    const db = await tablet(false);
    await expect(putHeldServe(db, mark('a', 'p'))).rejects.toMatchObject({ code: 'not_saved' });
  });

  it('a closed page left only the taps of another page load, once past their Deshacer', async () => {
    const db = await tablet();
    await putHeldServe(db, mark('old', 'an-earlier-page'));
    await putHeldServe(db, { ...mark('young', 'another-tab'), tappedAt: 5_000 });
    await putHeldServe(db, mark('live', PAGE));
    const early = await leftByClosedPages(db, 'd1', LEFT_AFTER_MS);
    expect(early.due).toEqual([]);
    expect(early.next).toBe(1_000 + LEFT_AFTER_MS);
    const later = await leftByClosedPages(db, 'd1', 1_000 + LEFT_AFTER_MS);
    expect(ids(later.due)).toEqual(['old']);
    expect(later.next).toBe(5_000 + LEFT_AFTER_MS);
    expect(ids((await leftByClosedPages(db, 'd1', 10 ** 9)).due)).toEqual(['old', 'young']);
  });

  it('a tap of another device is dropped, never saved; leaving the location empties them', async () => {
    const db = await tablet();
    await putHeldServe(db, mark('elsewhere', 'p', 'd0'));
    await putHeldServe(db, mark('here', 'p'));
    expect(ids((await leftByClosedPages(db, 'd1', 10 ** 9)).due)).toEqual(['here']);
    expect(ids(await readHeldServes(db))).toEqual(['here']);
    await clearLocal(await db());
    expect(await readHeldServes(db)).toEqual([]);
  });

  it('a row it cannot read as a tap is removed, never tried', async () => {
    const db = await tablet();
    const raw = await db();
    const bad: [string, string][] = [
      ['x', JSON.stringify({ ...mark('x', 'p'), tappedAt: 'soon' })],
      ['y', JSON.stringify({ ...mark('y', 'p'), targets: [{ orderId: 'o1', lineIds: [1] }] })],
      ['z', 'not json'],
      ['w', JSON.stringify(mark('not-w', 'p'))],
    ];
    const insert = `INSERT INTO serve_held (id, doc) VALUES (?, ?)`;
    await raw.batch(bad.map((params) => ({ sql: insert, params })));
    await putHeldServe(db, mark('ok', 'p'));
    expect(ids(await readHeldServes(db))).toEqual(['ok']);
    expect(await raw.query(`SELECT id FROM serve_held`)).toEqual([{ id: 'ok' }]);
  });
});
