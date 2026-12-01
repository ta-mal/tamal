import { beforeEach, describe, expect, it } from 'vitest';
import { type Centavos, centavos, type Me } from '@tamal/api-client';
import { openTestDb } from './drivers/node.testing';
import { migrate } from './schema';
import {
  addDraftLine,
  type CatalogSnapshot,
  clearDraft,
  listDraft,
  loadLocalState,
  saveSnapshot,
} from './store';
import type { LocalDb } from './types';

const me: Me = {
  user: { id: 'u1', name: 'Güero' },
  tenant: { id: 't1', name: 'Taquería de prueba' },
  role: 'owner',
  permissions: ['pos.sell'],
  all_locations: false,
  locations: [{ id: 'loc1', name: 'Centro' }],
};

const snapshot: CatalogSnapshot = {
  cursor: '7',
  location: { id: 'loc1', name: 'Centro' },
  menu_categories: [
    { id: 'c2', name: 'Bebidas', sort_order: 2 },
    { id: 'c1', name: 'Tacos', sort_order: 1 },
  ],
  menu_items: [
    {
      id: 'i1',
      name: 'Taco al pastor',
      short_name: 'PASTOR',
      category_id: 'c1',
      price: centavos(2800),
      station_id: 's1',
      sort_order: 1,
      is_active: true,
      is_available: true,
    },
    {
      id: 'i2',
      name: 'Agua de piña',
      short_name: null,
      category_id: 'c2',
      price: centavos(3000),
      station_id: null,
      sort_order: 2,
      is_active: true,
      is_available: false,
    },
    {
      id: 'i3',
      name: 'Platillo archivado',
      short_name: null,
      category_id: 'c1',
      price: centavos(100),
      station_id: null,
      sort_order: 3,
      is_active: false,
      is_available: true,
    },
  ],
  stations: [{ id: 's1', name: 'Cocina', kind: 'kitchen' }],
};

let db: LocalDb;

beforeEach(async () => {
  db = openTestDb();
  await migrate(db);
});

describe('migrate', () => {
  it('can run again without changing anything', async () => {
    await migrate(db);
    const rows = await db.query(`SELECT version FROM schema_migration`);
    expect(rows).toEqual([{ version: 1 }]);
  });
});

describe('snapshot', () => {
  it('starts empty', async () => {
    const state = await loadLocalState(db);
    expect(state).toMatchObject({ me: null, location: null, fetchedAt: null, items: [] });
  });

  it('is stored and read back without the network', async () => {
    await saveSnapshot(db, me, snapshot, new Date('2026-12-01T19:00:00Z'));
    const state = await loadLocalState(db);

    expect(state.me).toEqual(me);
    expect(state.location).toEqual({ id: 'loc1', name: 'Centro' });
    expect(state.fetchedAt).toBe('2026-12-01T19:00:00.000Z');
    expect(state.categories.map((c) => c.name)).toEqual(['Tacos', 'Bebidas']);
    expect(state.stations).toEqual([{ id: 's1', name: 'Cocina', kind: 'kitchen' }]);
    // Accents survive, money stays an integer, archived dishes are left out.
    expect(state.items).toEqual([
      {
        id: 'i1',
        category_id: 'c1',
        name: 'Taco al pastor',
        short_name: 'PASTOR',
        price: 2800,
        station_id: 's1',
        is_available: true,
      },
      {
        id: 'i2',
        category_id: 'c2',
        name: 'Agua de piña',
        short_name: null,
        price: 3000,
        station_id: null,
        is_available: false,
      },
    ]);
  });

  it('replaces the previous catalog instead of adding to it', async () => {
    await saveSnapshot(db, me, snapshot, new Date());
    const first = snapshot.menu_items[0];
    if (!first) throw new Error('fixture');
    await saveSnapshot(
      db,
      me,
      { ...snapshot, menu_items: [{ ...first, price: centavos(3200) }] },
      new Date(),
    );
    const state = await loadLocalState(db);
    expect(state.items.map((i) => [i.id, i.price])).toEqual([['i1', 3200]]);
  });

  it('keeps the old catalog whole when a save fails halfway', async () => {
    await saveSnapshot(db, me, snapshot, new Date('2026-12-01T19:00:00Z'));
    const first = snapshot.menu_items[0];
    if (!first) throw new Error('fixture');
    const broken: CatalogSnapshot = {
      ...snapshot,
      // The same id twice breaks the primary key after the old rows were already deleted.
      menu_items: [first, first],
    };

    await expect(saveSnapshot(db, me, broken, new Date())).rejects.toThrow();

    const state = await loadLocalState(db);
    expect(state.items).toHaveLength(2);
    expect(state.fetchedAt).toBe('2026-12-01T19:00:00.000Z');
  });

  it('refuses a price that is not an integer number of centavos', async () => {
    const first = snapshot.menu_items[0];
    if (!first) throw new Error('fixture');
    // The types no longer let a float be money, so this is what a broken server would send.
    const wrong = { ...snapshot, menu_items: [{ ...first, price: 28.5 as Centavos }] };
    await expect(saveSnapshot(db, me, wrong, new Date())).rejects.toThrow();
  });
});

describe('test order', () => {
  it('keeps lines in the order they were added and survives a snapshot refresh', async () => {
    await saveSnapshot(db, me, snapshot, new Date());
    const [pastor, agua] = (await loadLocalState(db)).items;
    if (!pastor || !agua) throw new Error('fixture');

    await addDraftLine(db, pastor, new Date('2026-12-01T19:00:00.000Z'));
    await addDraftLine(db, agua, new Date('2026-12-01T19:00:00.005Z'));
    await addDraftLine(db, pastor, new Date('2026-12-01T19:00:01.000Z'));
    await saveSnapshot(db, me, snapshot, new Date());

    const draft = await listDraft(db);
    expect(draft.map((l) => l.name)).toEqual(['Taco al pastor', 'Agua de piña', 'Taco al pastor']);
    expect(draft.map((l) => l.unit_price)).toEqual([2800, 3000, 2800]);
    expect(new Set(draft.map((l) => l.id)).size).toBe(3);
  });

  it('can be emptied', async () => {
    await saveSnapshot(db, me, snapshot, new Date());
    const [pastor] = (await loadLocalState(db)).items;
    if (!pastor) throw new Error('fixture');
    await addDraftLine(db, pastor, new Date());
    await clearDraft(db);
    expect(await listDraft(db)).toEqual([]);
  });
});
