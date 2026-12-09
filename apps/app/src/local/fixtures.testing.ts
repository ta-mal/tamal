import {
  type Area,
  decimal,
  type MenuCategory,
  type Order,
  type PosSettings,
  type PosSnapshot,
  type PosStaff,
  type PullChanges,
  type PullResponse,
  type PushResult,
  type SyncFlag,
  type Station,
  type Table,
} from '@tamal/api-client';
import {
  DEVICES,
  GROUPS,
  id,
  ITEMS,
  LOCATION,
  STAFF,
  T0,
  TABLES,
} from '@tamal/pos-documents/testing';
import { openTestDb, type TestDb } from '../db/drivers/node.testing';
import { type BatchLimits, createLocalStore, type LocalStore, type PushBatch, q } from './index';

/**
 * For the tests of the local store: a small restaurant as a snapshot (the menu of
 * `@tamal/pos-documents/testing`, a floor, three people), a store on real SQLite, and a clock
 * the test moves by hand.
 */

export { DEVICES, GROUPS, id, ITEMS, LOCATION, STAFF, T0, TABLES };

export const AREAS: Area[] = [
  { id: id(11, 1), location_id: LOCATION.id, name: 'Salón', sort_order: 1, version: 1 },
  { id: id(11, 2), location_id: LOCATION.id, name: 'Terraza', sort_order: 2, version: 1 },
];

export const FLOOR_TABLES: Table[] = [
  { id: TABLES[0].id, area_id: id(11, 1), label: TABLES[0].label, sort_order: 1, version: 1 },
  { id: TABLES[1].id, area_id: id(11, 1), label: TABLES[1].label, sort_order: 2, version: 1 },
  { id: TABLES[2].id, area_id: id(11, 2), label: TABLES[2].label, sort_order: 1, version: 1 },
];

export const CATEGORIES: MenuCategory[] = [
  { id: id(6, 1), name: 'Tacos', sort_order: 1, version: 1 },
  { id: id(6, 2), name: 'Bebidas', sort_order: 2, version: 1 },
];

export const STATIONS: Station[] = [
  { id: id(6, 9), location_id: LOCATION.id, name: 'Cocina', kind: 'kitchen', version: 1 },
];

export const PEOPLE: PosStaff[] = [
  {
    id: STAFF[0],
    display_name: 'Ana',
    role: 'waiter',
    permissions: ['pos.sell', 'pos.pay'],
    is_active: true,
    pin: { algo: 'pbkdf2-sha256', iterations: 100_000, salt_b64: 'c2FsdA==', hash_b64: 'aGFzaA==' },
  },
  {
    id: STAFF[1],
    display_name: 'Beto',
    role: 'cashier',
    permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
    is_active: true,
    pin: null,
  },
  {
    id: STAFF[2],
    display_name: 'Marisol',
    role: 'manager',
    permissions: ['pos.sell', 'pos.pay', 'pos.void', 'pos.discount', 'pos.reopen'],
    is_active: true,
    pin: null,
  },
];

export const SETTINGS: PosSettings = {
  default_tax_rate: decimal('0.16'),
  tip_presets_pct: [decimal('10'), decimal('15')],
  void_reasons: [{ code: 'wrong_item', label_es: 'Se pidió por error' }],
  discount_reasons: [{ code: 'promo', label_es: 'Promoción' }],
  cash_movement_reasons: [{ code: 'supplies', label_es: 'Compra de insumos' }],
  waste_reasons: [{ code: 'dropped', label_es: 'Se cayó' }],
  min_app_version: '0.1.0',
};

export function snapshotOf(more: Partial<PosSnapshot> = {}): PosSnapshot {
  return {
    cursor: '10',
    generated_at: new Date(T0).toISOString(),
    location: { ...LOCATION, receipt: { legal_name: 'Taquería de prueba SA de CV' } },
    settings: SETTINGS,
    menu_categories: CATEGORIES,
    menu_items: ITEMS,
    modifier_groups: GROUPS,
    areas: AREAS,
    tables: FLOOR_TABLES,
    stations: STATIONS,
    staff: PEOPLE,
    open_orders: [],
    open_shifts: [],
    shift_orders: [],
    cash_movements: [],
    ...more,
  };
}

export function pullOf(cursor: string, changes: PullChanges = {}, more = false): PullResponse {
  return { cursor, has_more: more, changes, server_time: new Date(T0).toISOString() };
}

/** What the server would send back for a document: the same facts through JSON, as a copy. */
export function fromServer<T>(document: T): T {
  return JSON.parse(JSON.stringify(document)) as T;
}

export interface TestStore {
  local: LocalStore;
  db: TestDb;
  /** The device's clock. The test moves it. */
  clock: { now: number };
}

/** A store on a new database (in memory unless a file is named), with the clock at `T0`. */
export function testStore(file?: string, journal?: 'wal' | 'delete'): TestStore {
  const db = openTestDb(file, journal);
  const clock = { now: T0 };
  const local = createLocalStore({ open: () => Promise.resolve(db), now: () => clock.now });
  return { local, db, clock };
}

/** A store that already took the snapshot and has its folio prefix: ready to sell. */
export async function readyStore(snapshot: PosSnapshot = snapshotOf()): Promise<TestStore> {
  const store = testStore();
  await store.local.incoming.snapshot(snapshot);
  await store.local.device.pair('B');
  return store;
}

/** The batch that waits. A test that expects one fails here, clearly, when there is none. */
export async function waitingBatch(
  local: LocalStore,
  limits?: Partial<BatchLimits>,
): Promise<PushBatch> {
  const batch = await local.outbox.next(limits);
  if (batch === null) throw new Error('Nothing waits in the outbox.');
  return batch;
}

/** What a server that takes every document of a batch answers. */
export function answerOf(
  batch: PushBatch,
  outcome: PushResult['outcome'] = 'applied',
  flags: SyncFlag[] = [],
): PushResult[] {
  return batch.sent.map((each) => ({ entity: each.entity, id: each.id, outcome, flags }));
}

/** The server confirmed the batch that waits. */
export async function confirmWaiting(
  local: LocalStore,
  outcome: PushResult['outcome'] = 'applied',
): Promise<PushBatch> {
  const batch = await waitingBatch(local);
  await local.outbox.settle(batch, answerOf(batch, outcome));
  return batch;
}

/** The order as the device holds it now. Fails the test when it does not. */
export async function theOrder(local: LocalStore, orderId: string): Promise<Order> {
  const order = await local.read(q.order(orderId));
  if (order === null) throw new Error(`Order ${orderId} is not on the device.`);
  return order;
}

/** The n-th of a list the test knows is that long. */
export function nth<T>(items: readonly T[], n: number): T {
  const item = items[n];
  if (item === undefined) throw new Error(`The list has no item ${n}.`);
  return item;
}

/** The lines of an order that are still on it. */
export function liveLines(order: Order) {
  return (order.lines ?? []).filter((line) => line.void == null);
}
