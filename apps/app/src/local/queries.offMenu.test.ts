import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, item, PASTOR, snapshotOf } from './fixtures.testing';
import { readMenu } from './queries';

/** #1930: the menu lists that feed marking and the sold-out views never show the hidden item. */

const FUERA = item(290, 'Fuera de menú', 100, { open_price: true, off_menu: true });

describe('readMenu and the dish not on the menu (#1930)', () => {
  it('leaves it out, so a cook cannot mark it sold out', async () => {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf({ menu_items: [PASTOR, FUERA], staff: [ANA] }));
    const names = (await readMenu(db)).flatMap((s) => s.items.map((i) => i.name));
    expect(names).toContain(PASTOR.name);
    expect(names).not.toContain('Fuera de menú');
  });
});
