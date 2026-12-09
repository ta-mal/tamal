import type {
  Area,
  CashMovement,
  Location,
  MenuCategory,
  MenuItem,
  ModifierGroup,
  Order,
  OrderStatus,
  PosSettings,
  PosStaff,
  PushEntity,
  Shift,
  Station,
  SyncFlag,
  Table,
} from '@tamal/api-client';
import { centavos, type PaymentMethod } from '@tamal/api-client';
import { type ShiftCash, shiftCash, type ShiftPayment } from '@tamal/pos-documents';
import { firstRow, type Query, type Reader, tags } from './core';
import { type DeviceIdentity, readDevice } from './device';
import type { Row } from '../db/types';
import {
  type Catalog,
  type CatalogKind,
  catalogTable,
  type StateKey,
  stored,
  type Stored,
} from './rows';

/**
 * The read layer: every question a screen may ask the local database, typed.
 *
 *   const menu = useLocal(q.menu());
 *   const order = useLocal(q.order(orderId));
 *
 * A query gives back the contract's own types (`Order`, `MenuItem`, `Shift`...), parsed from
 * the stored documents, or a small shape made only of them (`Floor`, `Menu`). It names the
 * change keys it depends on, so it runs again when a write or a pull touches one of them and
 * at no other time: adding a line to one order reads that order again, and the list of open
 * orders, and nothing else.
 *
 * What comes back is frozen. To change something, call a command (`commands.ts`).
 * To add a question, add it here: a screen has no other way to the database.
 */

async function state<K extends 'location' | 'settings'>(
  db: Reader,
  key: K,
): Promise<Stored[K] | null> {
  const row = await firstRow(db, `SELECT value FROM local_state WHERE key = ?`, [key]);
  return row === undefined ? null : stored(key, row.value);
}

async function stateText(db: Reader, key: StateKey): Promise<string | null> {
  const row = await firstRow(db, `SELECT value FROM local_state WHERE key = ?`, [key]);
  return row === undefined ? null : String(row.value);
}

interface CatalogOptions {
  /** Also what was archived (`is_active: false`). Left out: only what is in use. */
  includeInactive?: boolean;
}

async function catalog<K extends CatalogKind>(
  db: Reader,
  kind: K,
  options: CatalogOptions = {},
): Promise<Catalog[K][]> {
  const rows = await db.query(
    `SELECT doc FROM ${catalogTable(kind)} ORDER BY sort_order, name, id`,
  );
  const items = rows.map((row) => stored(kind, row.doc));
  if (options.includeInactive === true) return items;
  return items.filter((item) => item.is_active !== false);
}

function docs<K extends keyof Stored>(kind: K, rows: readonly Row[]): Stored[K][] {
  return rows.map((row) => stored(kind, row.doc));
}

// What the queries give back -------------------------------------------------------------------

/** What the device holds, in one glance. */
export interface LocalStatus {
  /** The location the device sells at, or null before the first snapshot. */
  location: Location | null;
  /** When the snapshot was taken, by the device's clock. Null: there is none yet. */
  snapshotAt: string | null;
  /** When the server last sent something that was saved, by the device's clock. */
  syncedAt: string | null;
  device: DeviceIdentity | null;
}

/** The menu, ready to draw: what is in use, in the order the manager gave it. */
export interface Menu {
  categories: MenuCategory[];
  items: MenuItem[];
  modifierGroups: ModifierGroup[];
}

export interface FloorTable {
  table: Table;
  /** The open orders at this table. None: the table is free. */
  orders: Order[];
}

export interface FloorArea {
  area: Area;
  tables: FloorTable[];
}

/** The floor as a waiter sees it: every table by area, with what is open on it. */
export interface Floor {
  areas: FloorArea[];
  /** Open orders with no table on the floor: takeout, quick sales, a table since archived. */
  elsewhere: Order[];
}

/** A shift's cash as this device knows it (money rule 14). */
export interface ShiftCashReport extends ShiftCash {
  shift: Shift;
  movements: CashMovement[];
  /**
   * False when the device may not hold everything that happened in the shift: a snapshot
   * replaced what it had and did not carry this shift (it carries the open ones whole, with
   * their cash movements and the orders already paid in them), or old orders of it were
   * pruned. The amounts are then a lower bound, and the server's shift report is the one to
   * trust.
   */
  complete: boolean;
}

/** What waits to be pushed. */
export interface OutboxSummary {
  /** Documents changed here that the server has not confirmed: `waiting + refused`. */
  count: number;
  /** When the oldest of those changes was made, by the device's clock. */
  oldestSince: number | null;
  /** How many of them the server refused: a bug to report, not a sale lost. */
  refused: number;
  /** How many are on their way: they go by themselves as soon as the server answers. */
  waiting: number;
  /** When the oldest change that is on its way was made. */
  oldestWaiting: number | null;
}

/** One document of the outbox, with what a person can recognise it by. */
export interface WaitingDocument {
  entity: PushEntity;
  id: string;
  /** An order's folio. Null for a shift and a cash movement. */
  folio: string | null;
  /** When its oldest change that the server has not confirmed was made. */
  since: number;
  /** How many pushes carried it and got no confirmation. */
  attempts: number;
  /** What the server answered when it refused it. Null: it is on its way. */
  error: string | null;
}

/** A document this device sent that the server stored with something for a manager to see. */
export interface FlaggedDocument {
  entity: PushEntity;
  id: string;
  folio: string | null;
  flags: SyncFlag[];
  /** When the server said so. */
  at: number;
}

export interface OutboxDetail {
  /** On their way, the oldest change first. At most `OUTBOX_DETAIL_LIMIT`. */
  waiting: WaitingDocument[];
  /** Refused by the server: kept here until someone looks. */
  refused: WaitingDocument[];
  /** For a manager, never for the waiter (contract section 5.3, rule 13). Newest first. */
  flagged: FlaggedDocument[];
}

/** The longest list the detail shows of each kind: the summary has the real count. */
export const OUTBOX_DETAIL_LIMIT = 50;

function waitingDocument(row: Row): WaitingDocument {
  return {
    entity: String(row.entity) as PushEntity,
    id: String(row.id),
    folio: row.folio == null ? null : String(row.folio),
    since: Number(row.since_ms),
    attempts: Number(row.attempts),
    error: row.error == null ? null : String(row.error),
  };
}

export interface LocalCounts {
  menuItems: number;
  tables: number;
  staff: number;
  openOrders: number;
  orders: number;
  shifts: number;
  cashMovements: number;
}

export interface OrdersFilter {
  status?: OrderStatus;
  /** `YYYY-MM-DD`. */
  businessDate?: string;
}

// The queries ----------------------------------------------------------------------------------

const everyCatalog = (kinds: readonly CatalogKind[]) => kinds.map((kind) => tags.catalog(kind));

export const q = {
  status: (): Query<LocalStatus> => ({
    key: ['status'],
    tags: [tags.state],
    run: async (db) => ({
      location: await state(db, 'location'),
      snapshotAt: await stateText(db, 'snapshot_at'),
      syncedAt: await stateText(db, 'synced_at'),
      device: await readDevice(db),
    }),
  }),

  /** The location with its receipt header (`location.receipt`). */
  location: (): Query<Location | null> => ({
    key: ['location'],
    tags: [tags.state],
    run: (db) => state(db, 'location'),
  }),

  /** Tax, tip presets and the reasons for a void, a discount, a cash movement, waste. */
  settings: (): Query<PosSettings | null> => ({
    key: ['settings'],
    tags: [tags.state],
    run: (db) => state(db, 'settings'),
  }),

  menu: (options: CatalogOptions = {}): Query<Menu> => ({
    key: ['menu', options.includeInactive === true],
    tags: everyCatalog(['menu_categories', 'menu_items', 'modifier_groups']),
    run: async (db) => ({
      categories: await catalog(db, 'menu_categories', options),
      items: await catalog(db, 'menu_items', options),
      modifierGroups: await catalog(db, 'modifier_groups', options),
    }),
  }),

  stations: (options: CatalogOptions = {}): Query<Station[]> => ({
    key: ['stations', options.includeInactive === true],
    tags: everyCatalog(['stations']),
    run: (db) => catalog(db, 'stations', options),
  }),

  /** The people who may use this device, with the verifier of each PIN (#141 reads this). */
  staff: (options: CatalogOptions = {}): Query<PosStaff[]> => ({
    key: ['staff', options.includeInactive === true],
    tags: everyCatalog(['staff']),
    run: (db) => catalog(db, 'staff', options),
  }),

  floor: (): Query<Floor> => ({
    key: ['floor'],
    tags: [...everyCatalog(['areas', 'tables']), tags.orders],
    run: async (db) => {
      const areas = await catalog(db, 'areas');
      const tables = await catalog(db, 'tables');
      const open = await openOrders(db);
      const seated = new Map<string, Order[]>();
      const shown = new Set<string>();
      for (const area of areas) {
        for (const table of tables) if (table.area_id === area.id) shown.add(table.id);
      }
      const elsewhere: Order[] = [];
      for (const order of open) {
        if (order.table_id != null && shown.has(order.table_id)) {
          const at = seated.get(order.table_id);
          if (at) at.push(order);
          else seated.set(order.table_id, [order]);
        } else {
          elsewhere.push(order);
        }
      }
      return {
        areas: areas.map((area) => ({
          area,
          tables: tables
            .filter((table) => table.area_id === area.id)
            .map((table) => ({ table, orders: seated.get(table.id) ?? [] })),
        })),
        elsewhere,
      };
    },
  }),

  /** One order, whole: lines, checks, payments, trail. Null when the device has no such id. */
  order: (id: string): Query<Order | null> => ({
    key: ['order', id],
    tags: [tags.order(id)],
    run: async (db) => {
      const row = await firstRow(db, `SELECT doc FROM pos_order WHERE id = ?`, [id]);
      return row === undefined ? null : stored('order', row.doc);
    },
  }),

  /** The open orders, oldest first. */
  openOrders: (): Query<Order[]> => ({
    key: ['orders', 'open'],
    tags: [tags.orders],
    run: openOrders,
  }),

  /** Orders by status or business date, oldest first: the day's list of the cashier. */
  orders: (filter: OrdersFilter = {}): Query<Order[]> => ({
    key: ['orders', filter.status ?? null, filter.businessDate ?? null],
    tags: [tags.orders],
    run: async (db) => {
      const where: string[] = [];
      const params: string[] = [];
      if (filter.status !== undefined) {
        where.push('status = ?');
        params.push(filter.status);
      }
      if (filter.businessDate !== undefined) {
        where.push('business_date = ?');
        params.push(filter.businessDate);
      }
      return docs(
        'order',
        await db.query(
          `SELECT doc FROM pos_order ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY opened_ms, id`,
          params,
        ),
      );
    },
  }),

  /** Every open shift the device knows of, oldest first. */
  openShifts: (): Query<Shift[]> => ({
    key: ['shifts', 'open'],
    tags: [tags.shifts],
    run: async (db) =>
      docs(
        'shift',
        await db.query(`SELECT doc FROM pos_shift WHERE status = 'open' ORDER BY opened_ms, id`),
      ),
  }),

  /** The open shift of this device: the drawer its payments go to. Null: none is open. */
  deviceShift: (): Query<Shift | null> => ({
    key: ['shifts', 'device'],
    tags: [tags.shifts, tags.state],
    run: deviceShift,
  }),

  /** What should be in the drawer of a shift, and what it is made of. */
  shiftCash: (shiftId: string): Query<ShiftCashReport | null> => ({
    key: ['shiftCash', shiftId],
    tags: [tags.shifts, tags.cash],
    run: (db) => shiftCashReport(db, shiftId),
  }),

  outbox: (): Query<OutboxSummary> => ({
    key: ['outbox'],
    tags: [tags.outbox],
    run: async (db) => {
      const row = await firstRow(
        db,
        `SELECT COUNT(*) AS every, MIN(since_ms) AS oldest, COUNT(error) AS refused,
                MIN(CASE WHEN error IS NULL THEN since_ms END) AS oldest_waiting
           FROM outbox`,
      );
      const count = Number(row?.every ?? 0);
      const refused = Number(row?.refused ?? 0);
      return {
        count,
        oldestSince: row?.oldest == null ? null : Number(row.oldest),
        refused,
        waiting: count - refused,
        oldestWaiting: row?.oldest_waiting == null ? null : Number(row.oldest_waiting),
      };
    },
  }),

  /** The outbox, document by document, for the list a person opens from the connection bar. */
  outboxDetail: (): Query<OutboxDetail> => ({
    key: ['outbox', 'detail'],
    tags: [tags.outbox],
    run: async (db) => {
      const list = (where: string) =>
        db.query(
          `SELECT o.entity, o.id, o.since_ms, o.attempts, o.error, d.folio
             FROM outbox o LEFT JOIN pos_order d ON o.entity = 'order' AND d.id = o.id
            WHERE ${where} ORDER BY o.since_ms, o.id LIMIT ?`,
          [OUTBOX_DETAIL_LIMIT],
        );
      // Kept as the server last said it: by the answer to a push, then by the order itself
      // each time a pull brings it (`apply.ts`).
      const flagged = await db.query(
        `SELECT f.entity, f.id, f.flags, f.at_ms, d.folio
           FROM outbox_flag f LEFT JOIN pos_order d ON f.entity = 'order' AND d.id = f.id
          ORDER BY f.at_ms DESC, f.id LIMIT ?`,
        [OUTBOX_DETAIL_LIMIT],
      );
      return {
        waiting: (await list(`o.error IS NULL`)).map(waitingDocument),
        refused: (await list(`o.error IS NOT NULL`)).map(waitingDocument),
        flagged: flagged.map((row) => ({
          entity: String(row.entity) as PushEntity,
          id: String(row.id),
          folio: row.folio == null ? null : String(row.folio),
          flags: String(row.flags).split(',').filter(Boolean) as SyncFlag[],
          at: Number(row.at_ms),
        })),
      };
    },
  }),

  /** How much is on the device: for the diagnostics screen. */
  counts: (): Query<LocalCounts> => ({
    key: ['counts'],
    tags: [...everyCatalog(['menu_items', 'tables', 'staff']), tags.orders, tags.shifts, tags.cash],
    run: async (db) => {
      const row = await firstRow(
        db,
        `SELECT (SELECT COUNT(*) FROM menu_item) AS menu_items,
                (SELECT COUNT(*) FROM floor_table) AS floor_tables,
                (SELECT COUNT(*) FROM staff) AS staff,
                (SELECT COUNT(*) FROM pos_order WHERE status = 'open') AS open_orders,
                (SELECT COUNT(*) FROM pos_order) AS orders,
                (SELECT COUNT(*) FROM pos_shift) AS shifts,
                (SELECT COUNT(*) FROM pos_cash_movement) AS cash_movements`,
      );
      return {
        menuItems: Number(row?.menu_items ?? 0),
        tables: Number(row?.floor_tables ?? 0),
        staff: Number(row?.staff ?? 0),
        openOrders: Number(row?.open_orders ?? 0),
        orders: Number(row?.orders ?? 0),
        shifts: Number(row?.shifts ?? 0),
        cashMovements: Number(row?.cash_movements ?? 0),
      };
    },
  }),
};

// Reads the commands share with the queries ----------------------------------------------------

export async function openOrders(db: Reader): Promise<Order[]> {
  return docs(
    'order',
    await db.query(`SELECT doc FROM pos_order WHERE status = 'open' ORDER BY opened_ms, id`),
  );
}

export async function deviceShift(db: Reader): Promise<Shift | null> {
  const device = await readDevice(db);
  if (device === null) return null;
  const row = await firstRow(
    db,
    `SELECT doc FROM pos_shift WHERE status = 'open' AND device_id = ?
     ORDER BY opened_ms DESC, id LIMIT 1`,
    [device.deviceId],
  );
  return row === undefined ? null : stored('shift', row.doc);
}

export async function shiftCashReport(
  db: Reader,
  shiftId: string,
): Promise<ShiftCashReport | null> {
  const row = await firstRow(db, `SELECT doc, seen_whole FROM pos_shift WHERE id = ?`, [shiftId]);
  if (row === undefined) return null;
  const shift = stored('shift', row.doc);
  const payments = (
    await db.query(`SELECT method, amount, tip, reversed FROM pos_payment WHERE shift_id = ?`, [
      shiftId,
    ])
  ).map((each): ShiftPayment => ({
    method: String(each.method) as PaymentMethod,
    amount: centavos(Number(each.amount)),
    tip: centavos(Number(each.tip)),
    reversed: Number(each.reversed) === 1,
  }));
  const movements = docs(
    'cash_movement',
    await db.query(`SELECT doc FROM pos_cash_movement WHERE shift_id = ? ORDER BY created_ms, id`, [
      shiftId,
    ]),
  );
  return {
    ...shiftCash(shift, payments, movements),
    shift,
    movements,
    complete: Number(row.seen_whole) === 1,
  };
}

/** A whole catalog collection by id, for the commands that copy facts out of it. */
export async function catalogItem<K extends CatalogKind>(
  db: Reader,
  kind: K,
  id: string,
): Promise<Catalog[K] | null> {
  const row = await firstRow(db, `SELECT doc FROM ${catalogTable(kind)} WHERE id = ?`, [id]);
  return row === undefined ? null : stored(kind, row.doc);
}

export function readState<K extends 'location' | 'settings'>(
  db: Reader,
  key: K,
): Promise<Stored[K] | null> {
  return state(db, key);
}

export async function readStateText(db: Reader, key: StateKey): Promise<string | null> {
  return stateText(db, key);
}
