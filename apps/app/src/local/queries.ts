import type { MenuItem } from '@tamal/api-client';
import type { LocalDb } from '../db/types';

/** What screens read from the local database. Never the network: the POS answers from here. */

export interface MenuEntry {
  id: string;
  name: string;
  /** Centavos, with IVA. */
  price: number;
  /** False when it is sold out today ('86'). */
  available: boolean;
}

export interface MenuSection {
  id: string;
  name: string;
  items: MenuEntry[];
}

/**
 * The menu as the POS shows it: categories in their order with their items in theirs. Archived
 * items are left out, and so is a category with nothing left in it.
 */
export async function readMenu(db: LocalDb): Promise<MenuSection[]> {
  const categories = await db.query(
    `SELECT id, name FROM menu_category ORDER BY sort_order, name, id`,
  );
  const items = await db.query(
    `SELECT category_id, doc FROM menu_item ORDER BY sort_order, name, id`,
  );
  const byCategory = new Map<string, MenuEntry[]>();
  for (const row of items) {
    const m = JSON.parse(String(row.doc)) as MenuItem;
    if (m.is_active === false) continue;
    const list = byCategory.get(m.category_id) ?? [];
    list.push({ id: m.id, name: m.name, price: m.price, available: m.is_available !== false });
    byCategory.set(m.category_id, list);
  }
  return categories
    .map((c) => ({
      id: String(c.id),
      name: String(c.name),
      items: byCategory.get(String(c.id)) ?? [],
    }))
    .filter((c) => c.items.length > 0);
}
