import {
  centavos,
  type Centavos,
  type Me,
  type MenuCategory,
  type MenuItem,
  type PosSnapshot,
  type Station,
} from '@tamal/api-client';
import { uuidv7 } from '../uuid';
import type { LocalDb, SqlStatement } from './types';

/** What the screen shows. It always comes from the device, never straight from the network. */
export interface LocalState {
  me: Me | null;
  location: { id: string; name: string } | null;
  /** When the snapshot on this device was downloaded (ISO), or null if there is none yet. */
  fetchedAt: string | null;
  categories: LocalCategory[];
  items: LocalMenuItem[];
  stations: LocalStation[];
  draft: DraftLine[];
}

// The fields of the contract's models that this proof keeps on the device.
export type LocalCategory = Required<Pick<MenuCategory, 'id' | 'name' | 'sort_order'>>;
export type LocalMenuItem = Required<
  Pick<
    MenuItem,
    'id' | 'name' | 'short_name' | 'category_id' | 'price' | 'station_id' | 'is_available'
  >
>;
export type LocalStation = Pick<Station, 'id' | 'name' | 'kind'>;

/** What `saveSnapshot` reads of a snapshot. A whole `PosSnapshot` fits. */
export interface CatalogSnapshot {
  cursor: PosSnapshot['cursor'];
  location: Pick<PosSnapshot['location'], 'id' | 'name'>;
  menu_categories: readonly Pick<MenuCategory, 'id' | 'name' | 'sort_order'>[];
  menu_items: readonly Pick<
    MenuItem,
    | 'id'
    | 'name'
    | 'short_name'
    | 'category_id'
    | 'price'
    | 'station_id'
    | 'sort_order'
    | 'is_active'
    | 'is_available'
  >[];
  stations: readonly LocalStation[];
}

/** One line of the test order kept on the device. */
export interface DraftLine {
  id: string;
  menu_item_id: string;
  name: string;
  unit_price: Centavos;
  station_id: string | null;
  created_at: string;
}

const upsertMeta = (key: string, value: string): SqlStatement => ({
  sql: `INSERT INTO meta (key, value) VALUES (?, ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  params: [key, value],
});

/** Replaces the catalog on the device with the snapshot, in one transaction. */
export async function saveSnapshot(
  db: LocalDb,
  me: Me,
  snapshot: CatalogSnapshot,
  fetchedAt: Date,
): Promise<void> {
  const statements: SqlStatement[] = [
    { sql: `DELETE FROM menu_category` },
    { sql: `DELETE FROM menu_item` },
    { sql: `DELETE FROM station` },
  ];
  for (const c of snapshot.menu_categories) {
    statements.push({
      sql: `INSERT INTO menu_category (id, name, sort_order) VALUES (?, ?, ?)`,
      params: [c.id, c.name, c.sort_order ?? 0],
    });
  }
  for (const item of snapshot.menu_items) {
    // A field with a default is optional in the contract's types: left out means true here.
    if (item.is_active === false) continue;
    statements.push({
      sql: `INSERT INTO menu_item
              (id, category_id, name, short_name, price, station_id, sort_order, is_available)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        item.id,
        item.category_id,
        item.name,
        item.short_name ?? null,
        item.price,
        item.station_id ?? null,
        item.sort_order ?? 0,
        item.is_available === false ? 0 : 1,
      ],
    });
  }
  for (const s of snapshot.stations) {
    statements.push({
      sql: `INSERT INTO station (id, name, kind) VALUES (?, ?, ?)`,
      params: [s.id, s.name, s.kind],
    });
  }
  statements.push(
    upsertMeta('me', JSON.stringify(me)),
    upsertMeta(
      'location',
      JSON.stringify({ id: snapshot.location.id, name: snapshot.location.name }),
    ),
    upsertMeta('cursor', snapshot.cursor),
    upsertMeta('fetched_at', fetchedAt.toISOString()),
  );
  await db.batch(statements);
}

export async function loadLocalState(db: LocalDb): Promise<LocalState> {
  const meta = new Map<string, string>();
  for (const row of await db.query(`SELECT key, value FROM meta`)) {
    meta.set(String(row.key), String(row.value));
  }
  const json = (key: string): unknown => {
    const value = meta.get(key);
    return value === undefined ? null : JSON.parse(value);
  };

  const categories = await db.query(
    `SELECT id, name, sort_order FROM menu_category ORDER BY sort_order, name`,
  );
  const items = await db.query(
    `SELECT id, category_id, name, short_name, price, station_id, is_available
       FROM menu_item ORDER BY sort_order, name`,
  );
  const stations = await db.query(`SELECT id, name, kind FROM station ORDER BY name`);

  return {
    me: json('me') as Me | null,
    location: json('location') as { id: string; name: string } | null,
    fetchedAt: meta.get('fetched_at') ?? null,
    categories: categories.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      sort_order: Number(r.sort_order),
    })),
    items: items.map((r) => ({
      id: String(r.id),
      category_id: String(r.category_id),
      name: String(r.name),
      short_name: r.short_name === null ? null : String(r.short_name),
      price: centavos(Number(r.price)),
      station_id: r.station_id === null ? null : String(r.station_id),
      is_available: Number(r.is_available) === 1,
    })),
    stations: stations.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: String(r.kind) as Station['kind'],
    })),
    draft: await listDraft(db),
  };
}

/** Adds one unit of a dish to the test order. The id is made on the device (UUIDv7). */
export async function addDraftLine(db: LocalDb, item: LocalMenuItem, now: Date): Promise<void> {
  await db.batch([
    {
      sql: `INSERT INTO draft_line (id, menu_item_id, name, unit_price, station_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
      params: [
        uuidv7(now.getTime()),
        item.id,
        item.name,
        item.price,
        item.station_id,
        now.toISOString(),
      ],
    },
  ]);
}

export async function listDraft(db: LocalDb): Promise<DraftLine[]> {
  // A UUIDv7 starts with its creation time, so ordering by id is ordering by time.
  const rows = await db.query(
    `SELECT id, menu_item_id, name, unit_price, station_id, created_at
       FROM draft_line ORDER BY id`,
  );
  return rows.map((r) => ({
    id: String(r.id),
    menu_item_id: String(r.menu_item_id),
    name: String(r.name),
    unit_price: centavos(Number(r.unit_price)),
    station_id: r.station_id === null ? null : String(r.station_id),
    created_at: String(r.created_at),
  }));
}

export async function clearDraft(db: LocalDb): Promise<void> {
  await db.batch([{ sql: `DELETE FROM draft_line` }]);
}
