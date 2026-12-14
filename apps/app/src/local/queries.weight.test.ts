import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, item, PASTOR, snapshotOf } from './fixtures.testing';
import { readCatalog, readTicketContext } from './queries';

/** Which dishes are kilos (#749): archived ones too, since an old order may still name them. */

const KILO = item(210, 'Arrachera por kilo', 48000, { sold_by_weight: true });
const ARCHIVED_KILO = item(211, 'Cecina por kilo', 52000, {
  sold_by_weight: true,
  is_active: false,
});

async function tablet() {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(db, snapshotOf({ menu_items: [PASTOR, KILO, ARCHIVED_KILO], staff: [ANA] }));
  return db;
}

describe('the dishes sold by weight', () => {
  it('the catalog names them, the archived one included', async () => {
    const catalog = await readCatalog(await tablet());
    expect([...catalog.weightItems].sort()).toEqual([KILO.id, ARCHIVED_KILO.id].sort());
    expect(catalog.weightItems.has(PASTOR.id)).toBe(false);
    expect(catalog.weightItems.has(id(999))).toBe(false);
  });

  it('the ticket context names them, so a printed "2" can read "2 kg"', async () => {
    const context = await readTicketContext(await tablet());
    expect([...(context?.weightItems ?? [])].sort()).toEqual([KILO.id, ARCHIVED_KILO.id].sort());
  });
});
