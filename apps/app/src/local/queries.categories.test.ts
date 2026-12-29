import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { BEBIDAS, TACOS, pullOf, snapshotOf } from './fixtures.testing';
import { readCatalog, readMenu } from './queries';

/** TM-1934: what a manager does to the categories in the back office reaches the tablet's tabs. */

async function tablet() {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf());
  return db;
}

describe('the tabs follow the categories the manager set', () => {
  it('Bebidas moved first comes first, in the menu and in the order screen', async () => {
    const db = await tablet();
    expect((await readMenu(db)).map((c) => c.name)).toEqual(['Tacos', 'Bebidas']);
    await applyPull(
      db,
      pullOf('11', { menu_categories: { upserts: [{ ...BEBIDAS, sort_order: 0 }] } }),
    );
    expect((await readMenu(db)).map((c) => c.name)).toEqual(['Bebidas', 'Tacos']);
    expect((await readCatalog(db)).sections.map((c) => c.name)).toEqual(['Bebidas', 'Tacos']);
  });

  it('a renamed category shows its new name', async () => {
    const db = await tablet();
    await applyPull(
      db,
      pullOf('11', { menu_categories: { upserts: [{ ...TACOS, name: 'Antojitos' }] } }),
    );
    expect((await readMenu(db)).map((c) => c.name)).toContain('Antojitos');
  });

  it('a hidden category (is_active false) is left out of both, and comes back when shown', async () => {
    const db = await tablet();
    await applyPull(
      db,
      pullOf('11', { menu_categories: { upserts: [{ ...BEBIDAS, is_active: false }] } }),
    );
    expect((await readMenu(db)).map((c) => c.name)).toEqual(['Tacos']);
    expect((await readCatalog(db)).sections.map((c) => c.name)).toEqual(['Tacos']);
    await applyPull(
      db,
      pullOf('12', { menu_categories: { upserts: [{ ...BEBIDAS, is_active: true }] } }),
    );
    expect((await readMenu(db)).map((c) => c.name)).toEqual(['Tacos', 'Bebidas']);
  });
});
