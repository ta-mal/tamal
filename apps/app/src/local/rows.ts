import type {
  Area,
  CashMovement,
  Location,
  MenuCategory,
  MenuItem,
  ModifierGroup,
  Order,
  PosSettings,
  PosStaff,
  PushEntity,
  Shift,
  Station,
  Table,
} from '@tamal/api-client';
import { epochMillis } from '@tamal/pos-documents';
import type { SqlStatement, SqlValue } from '../db/types';
import type { DeviceIdentity } from './device';

/**
 * How a document of the contract becomes a row, in one place.
 *
 * A row is the whole document as JSON (`doc`) plus copies of the few facts the device looks
 * rows up by. Nothing else in the app writes these tables, so a column can never say something
 * its document does not. Reading goes the other way: the read layer orders and filters by the
 * columns and hands back `doc`, parsed, as the contract's type.
 */

// Reading a stored document back ---------------------------------------------------------------

/** What each kind of row holds in its `doc` (or, for what exists once, in its `value`). */
export interface Stored extends Catalog {
  order: Order;
  shift: Shift;
  cash_movement: CashMovement;
  location: Location;
  settings: PosSettings;
  device: DeviceIdentity;
}

/**
 * A stored document, as the type it was saved from. The text was written by this file from
 * that very type (or is the server's own, for the catalog), which is what makes the cast
 * honest; naming the kind keeps a caller from reading an order as a shift.
 */
export function stored<K extends keyof Stored>(kind: K, text: SqlValue | undefined): Stored[K] {
  if (typeof text !== 'string') {
    throw new Error(`The local database has a ${kind} row with no document.`);
  }
  return JSON.parse(text) as Stored[K];
}

// The catalog ----------------------------------------------------------------------------------

/** The collections of the snapshot and of the pull, by the name the contract gives them. */
export interface Catalog {
  menu_categories: MenuCategory;
  menu_items: MenuItem;
  modifier_groups: ModifierGroup;
  areas: Area;
  tables: Table;
  stations: Station;
  staff: PosStaff;
}
export type CatalogKind = keyof Catalog;

interface CatalogTable<T> {
  table: string;
  /** The columns beside `id`, `sort_order`, `name` and `doc`. */
  extra: readonly string[];
  row(item: T): { sort_order: number; name: string; extra: readonly SqlValue[] };
}

const CATALOG_TABLES: { readonly [K in CatalogKind]: CatalogTable<Catalog[K]> } = {
  menu_categories: {
    table: 'menu_category',
    extra: [],
    row: (item) => ({ sort_order: item.sort_order ?? 0, name: item.name, extra: [] }),
  },
  menu_items: {
    table: 'menu_item',
    extra: ['category_id', 'price'],
    row: (item) => ({
      sort_order: item.sort_order ?? 0,
      name: item.name,
      extra: [item.category_id, item.price],
    }),
  },
  modifier_groups: {
    table: 'modifier_group',
    extra: [],
    row: (item) => ({ sort_order: 0, name: item.name, extra: [] }),
  },
  areas: {
    table: 'area',
    extra: [],
    row: (item) => ({ sort_order: item.sort_order ?? 0, name: item.name, extra: [] }),
  },
  tables: {
    table: 'floor_table',
    extra: ['area_id'],
    row: (item) => ({ sort_order: item.sort_order ?? 0, name: item.label, extra: [item.area_id] }),
  },
  stations: {
    table: 'station',
    extra: [],
    row: (item) => ({ sort_order: 0, name: item.name, extra: [] }),
  },
  staff: {
    table: 'staff',
    extra: [],
    row: (item) => ({ sort_order: 0, name: item.display_name, extra: [] }),
  },
};

export const CATALOG_KINDS = Object.keys(CATALOG_TABLES) as CatalogKind[];

export function catalogTable(kind: CatalogKind): string {
  return CATALOG_TABLES[kind].table;
}

/** Saves one catalog row, new or not: the server's version replaces the device's whole. */
export function putCatalog<K extends CatalogKind>(kind: K, item: Catalog[K]): SqlStatement {
  const spec: CatalogTable<Catalog[K]> = CATALOG_TABLES[kind];
  const row = spec.row(item);
  const columns = ['id', 'sort_order', 'name', ...spec.extra, 'doc'];
  return {
    sql: `INSERT OR REPLACE INTO ${spec.table} (${columns.join(', ')})
          VALUES (${columns.map(() => '?').join(', ')})`,
    params: [item.id, row.sort_order, row.name, ...row.extra, JSON.stringify(item)],
  };
}

export function deleteCatalog(kind: CatalogKind, id: string): SqlStatement {
  return { sql: `DELETE FROM ${CATALOG_TABLES[kind].table} WHERE id = ?`, params: [id] };
}

export function clearCatalog(kind: CatalogKind): SqlStatement {
  return { sql: `DELETE FROM ${CATALOG_TABLES[kind].table}` };
}

// What exists once -----------------------------------------------------------------------------

/** The keys of `local_state`. Each has one writer, named beside it. */
export type StateKey =
  /** `Location` of the snapshot (apply). */
  | 'location'
  /** `PosSettings` (apply). */
  | 'settings'
  /** Where the next pull starts (apply, with the changes it came with). */
  | 'cursor'
  /** When the snapshot on the device was taken, by the device's clock (apply). */
  | 'snapshot_at'
  /** When the server last sent something that was saved, by the device's clock (apply). */
  | 'synced_at'
  /** This device: its id, made once, and its folio prefix from the pairing (device). */
  | 'device'
  /** The last folio number this device issued (commands, with the order it numbered). */
  | 'folio_counter';

export function putState(key: StateKey, value: string): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
    params: [key, value],
  };
}

// The working documents ------------------------------------------------------------------------

/**
 * The kinds of document this store keeps and pushes. A push can also carry PIN sessions
 * (contract 0.4), which the device does not write yet.
 */
export type DocumentEntity = Exclude<PushEntity, 'pin_session'>;

/** The table of each kind of document a device pushes. */
export const DOCUMENT_TABLE: Readonly<Record<DocumentEntity, string>> = {
  order: 'pos_order',
  shift: 'pos_shift',
  cash_movement: 'pos_cash_movement',
};

/**
 * Refuses the whole transaction unless the document is still at the revision it was read at.
 * Everything that writes holds the store's write lock, so this never fires; it is there for
 * the day something writes without it, which must fail loudly instead of losing a change.
 */
export function expectRev(entity: DocumentEntity, id: string, rev: number): SqlStatement {
  return {
    sql: `UPDATE write_guard SET holds =
            (SELECT COUNT(*) FROM ${DOCUMENT_TABLE[entity]} WHERE id = ? AND local_rev = ?)`,
    params: [id, rev],
  };
}

function orderColumns(order: Order): SqlValue[] {
  return [
    order.status,
    order.business_date,
    order.table_id ?? null,
    order.assigned_to,
    order.folio,
    epochMillis(order.opened_at),
    order.totals.total,
    order.totals.due,
  ];
}

const ORDER_COLUMNS = [
  'status',
  'business_date',
  'table_id',
  'assigned_to',
  'folio',
  'opened_ms',
  'total',
  'due',
] as const;

export function insertOrder(order: Order, rev: number): SqlStatement {
  return {
    sql: `INSERT INTO pos_order (id, ${ORDER_COLUMNS.join(', ')}, local_rev, doc)
          VALUES (?, ${ORDER_COLUMNS.map(() => '?').join(', ')}, ?, ?)`,
    params: [order.id, ...orderColumns(order), rev, JSON.stringify(order)],
  };
}

export function updateOrder(order: Order, rev: number): SqlStatement {
  return {
    sql: `UPDATE pos_order SET ${ORDER_COLUMNS.map((column) => `${column} = ?`).join(', ')},
            local_rev = ?, doc = ? WHERE id = ?`,
    params: [...orderColumns(order), rev, JSON.stringify(order), order.id],
  };
}

/**
 * The payments of an order, copied out for the shift's cash. A payment is never removed from
 * an order and only its reversal ever changes, so each is simply saved again.
 */
export function putPayments(order: Order, before?: Order): SqlStatement[] {
  const had = new Map((before?.payments ?? []).map((payment) => [payment.id, payment]));
  const statements: SqlStatement[] = [];
  for (const payment of order.payments ?? []) {
    const old = had.get(payment.id);
    if (old !== undefined && (old.reversal == null) === (payment.reversal == null)) continue;
    statements.push({
      sql: `INSERT OR REPLACE INTO pos_payment
              (id, order_id, shift_id, method, amount, tip, reversed)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        payment.id,
        order.id,
        payment.shift_id,
        payment.method,
        payment.amount,
        payment.tip ?? 0,
        payment.reversal == null ? 0 : 1,
      ],
    });
  }
  return statements;
}

export function deleteOrder(id: string): SqlStatement[] {
  return [
    { sql: `DELETE FROM pos_payment WHERE order_id = ?`, params: [id] },
    { sql: `DELETE FROM pos_order WHERE id = ?`, params: [id] },
  ];
}

const SHIFT_COLUMNS = ['status', 'device_id', 'business_date', 'opened_ms', 'opening_float'];

function shiftColumns(shift: Shift): SqlValue[] {
  return [
    shift.status,
    shift.device_id,
    shift.business_date,
    epochMillis(shift.opened_at),
    shift.opening_float,
  ];
}

export function insertShift(shift: Shift, rev: number, seenWhole: boolean): SqlStatement {
  return {
    sql: `INSERT INTO pos_shift (id, ${SHIFT_COLUMNS.join(', ')}, seen_whole, local_rev, doc)
          VALUES (?, ${SHIFT_COLUMNS.map(() => '?').join(', ')}, ?, ?, ?)`,
    params: [shift.id, ...shiftColumns(shift), seenWhole ? 1 : 0, rev, JSON.stringify(shift)],
  };
}

export function updateShift(shift: Shift, rev: number): SqlStatement {
  return {
    sql: `UPDATE pos_shift SET ${SHIFT_COLUMNS.map((column) => `${column} = ?`).join(', ')},
            local_rev = ?, doc = ? WHERE id = ?`,
    params: [...shiftColumns(shift), rev, JSON.stringify(shift), shift.id],
  };
}

const CASH_COLUMNS = ['shift_id', 'kind', 'amount', 'created_ms'];

function cashColumns(movement: CashMovement): SqlValue[] {
  return [movement.shift_id, movement.kind, movement.amount, epochMillis(movement.created_at)];
}

export function insertCashMovement(movement: CashMovement, rev: number): SqlStatement {
  return {
    sql: `INSERT INTO pos_cash_movement (id, ${CASH_COLUMNS.join(', ')}, local_rev, doc)
          VALUES (?, ${CASH_COLUMNS.map(() => '?').join(', ')}, ?, ?)`,
    params: [movement.id, ...cashColumns(movement), rev, JSON.stringify(movement)],
  };
}

export function updateCashMovement(movement: CashMovement, rev: number): SqlStatement {
  return {
    sql: `UPDATE pos_cash_movement SET ${CASH_COLUMNS.map((column) => `${column} = ?`).join(', ')},
            local_rev = ?, doc = ? WHERE id = ?`,
    params: [...cashColumns(movement), rev, JSON.stringify(movement), movement.id],
  };
}

// The outbox -----------------------------------------------------------------------------------

/**
 * Marks a document as changed on this device and not yet confirmed by the server. One row per
 * document: a second change moves `rev` and keeps `since_ms`, the moment the oldest change
 * that is still waiting was made. A change also clears an earlier refusal: the document is
 * not the one the server refused any more.
 */
export function markPending(entity: DocumentEntity, id: string, rev: number, nowMs: number) {
  return [
    {
      sql: `UPDATE outbox SET rev = ?, changed_ms = ?, attempts = 0, error = NULL
            WHERE entity = ? AND id = ?`,
      params: [rev, nowMs, entity, id],
    },
    {
      sql: `INSERT OR IGNORE INTO outbox (entity, id, rev, since_ms, changed_ms, attempts)
            VALUES (?, ?, ?, ?, ?, 0)`,
      params: [entity, id, rev, nowMs, nowMs],
    },
  ] satisfies SqlStatement[];
}
