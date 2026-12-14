import type { Area, MenuItem, Order, PosStaff, Table } from '@tamal/api-client';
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

export interface FloorTable {
  table: Table;
  /** Its open orders: none when the table is free, more than one when two were opened. */
  orders: Order[];
}

export interface FloorArea {
  area: Area;
  tables: FloorTable[];
}

export interface Floor {
  areas: FloorArea[];
  /** Open orders with no table on the floor: takeout, quick sales, or a table archived since. */
  elsewhere: Order[];
  /** Staff names by id, for "who has this table". */
  names: Readonly<Record<string, string>>;
}

/**
 * The floor as the POS shows it: active areas and tables in their order, each table with its
 * open orders. Closed orders kept for a shift's cash are not on the floor.
 */
export async function readFloor(db: LocalDb): Promise<Floor> {
  const areaRows = await db.query(`SELECT doc FROM area ORDER BY sort_order, name, id`);
  const tableRows = await db.query(`SELECT doc FROM floor_table ORDER BY sort_order, name, id`);
  const orderRows = await db.query(
    `SELECT doc FROM pos_order WHERE status = 'open' ORDER BY json_extract(doc, '$.opened_at'), id`,
  );
  const staffRows = await db.query(`SELECT doc FROM staff`);

  const byTable = new Map<string, Order[]>();
  const loose: Order[] = [];
  const tableIds = new Set<string>();
  const areas = areaRows
    .map((row) => JSON.parse(String(row.doc)) as Area)
    .filter((area) => area.is_active !== false);
  const areaIds = new Set(areas.map((area) => area.id));
  const tables = tableRows
    .map((row) => JSON.parse(String(row.doc)) as Table)
    .filter((table) => table.is_active !== false && areaIds.has(table.area_id));
  for (const table of tables) tableIds.add(table.id);
  for (const row of orderRows) {
    const order = JSON.parse(String(row.doc)) as Order;
    if (order.table_id != null && tableIds.has(order.table_id)) {
      byTable.set(order.table_id, [...(byTable.get(order.table_id) ?? []), order]);
    } else {
      loose.push(order);
    }
  }
  const names: Record<string, string> = {};
  for (const row of staffRows) {
    const person = JSON.parse(String(row.doc)) as PosStaff;
    names[person.id] = person.display_name;
  }
  return {
    areas: areas.map((area) => ({
      area,
      tables: tables
        .filter((table) => table.area_id === area.id)
        .map((table) => ({ table, orders: byTable.get(table.id) ?? [] })),
    })),
    elsewhere: loose,
    names,
  };
}
