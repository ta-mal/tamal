import type {
  Area,
  CashMovement,
  MenuCategory,
  MenuItem,
  ModifierGroup,
  Order,
  PosSnapshot,
  PosStaff,
  PullResponse,
  Shift,
  Station,
  Table,
} from '@tamal/api-client';
import { DATA_TABLES } from '../db/schema';
import type { LocalDb, SqlStatement } from '../db/types';

/**
 * What the server sends, into the local database: a snapshot, or one page of a pull. Each is
 * ONE transaction that also moves the cursor, so the device holds either everything a page
 * brought and the cursor after it, or none of it and the cursor before it. Killed anywhere, the
 * next run asks for the same page again, and applying a page twice changes nothing.
 *
 * What the server sends replaces what the device holds, as it came (contract section 5.3),
 * except an order in `order_pending`: the device's copy is newer until the server confirms it.
 */

/** Where the device stands: whose data it holds and where its next pull starts. */
export interface Held {
  locationId: string;
  cursor: string;
}

const json = (value: unknown): string => JSON.stringify(value);

function state(key: string, value: string): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES (?, ?)`,
    params: [key, value],
  };
}

function category(c: MenuCategory): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO menu_category (id, sort_order, name, doc) VALUES (?, ?, ?, ?)`,
    params: [c.id, c.sort_order ?? 0, c.name, json(c)],
  };
}

function menuItem(m: MenuItem): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO menu_item (id, sort_order, name, category_id, price, doc)
          VALUES (?, ?, ?, ?, ?, ?)`,
    params: [m.id, m.sort_order ?? 0, m.name, m.category_id, m.price, json(m)],
  };
}

function named(table: 'modifier_group' | 'area' | 'station') {
  return (row: ModifierGroup | Area | Station): SqlStatement => ({
    sql: `INSERT OR REPLACE INTO ${table} (id, sort_order, name, doc) VALUES (?, ?, ?, ?)`,
    params: [row.id, 'sort_order' in row ? (row.sort_order ?? 0) : 0, row.name, json(row)],
  });
}

function floorTable(t: Table): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO floor_table (id, sort_order, name, area_id, doc)
          VALUES (?, ?, ?, ?, ?)`,
    params: [t.id, t.sort_order ?? 0, t.label, t.area_id, json(t)],
  };
}

/**
 * A person, without their PIN verifier. The verifiers stay sealed in the tablet's vault
 * (device/tablet.ts): a copy here, unsealed, would let a copy of the browser's files guess
 * every PIN offline.
 */
function staff(s: PosStaff, index: number): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO staff (id, sort_order, name, doc) VALUES (?, ?, ?, ?)`,
    params: [s.id, index, s.display_name, json({ ...s, pin: null })],
  };
}

function order(o: Order): SqlStatement {
  // An order this device changed and has not pushed (`order_pending`) is newer than the
  // server's copy: it stays as it is until #143 pushes it and the server's merge comes back.
  return {
    sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc)
          SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM order_pending WHERE order_id = ?)`,
    params: [o.id, o.status, o.table_id ?? null, json(o), o.id],
  };
}

/** SQL: the push on its way (`push_batch`) carries this `order_pending` row's order. */
const IN_FLIGHT = `EXISTS (
  SELECT 1 FROM push_batch, json_each(push_batch.sent) AS sent
  WHERE json_extract(sent.value, '$.id') = order_pending.order_id)`;

/**
 * An order a pull brings and passes over because this device changed it (`order`): the page's
 * cursor moves past that copy, so the order is marked and the cursor held before the first
 * such page is kept (`refetch_from`, set once). Also whether a push carrying the order was out
 * then: its answer may be a replay of one given before that copy (#726). When the server
 * confirms the push and wrote nothing newer, `settle` (`outbox.ts`) sends the cursor back
 * there, and the next pull brings the server's copy as it is then (contract 5.5: a pull from an
 * older cursor repeats documents as they are now). Runs before the page moves the cursor. One
 * marked by a snapshot takes a snapshot instead (#720).
 */
function pulledOrder(o: Order): SqlStatement[] {
  return [
    order(o),
    {
      sql: `INSERT OR IGNORE INTO local_state (key, value)
            SELECT 'refetch_from', value FROM local_state
            WHERE key = 'cursor' AND EXISTS (
              SELECT 1 FROM order_pending
              WHERE order_id = ? AND skipped IS NOT 'snapshot' AND refused IS NULL)`,
      params: [o.id],
    },
    {
      // A refused order may wait for a long time: it never holds `refetch_from` (`outbox.ts`
      // `unpin`), so a snapshot brings its copy instead, if ever needed.
      sql: `UPDATE order_pending
            SET skipped = COALESCE(
                  skipped, CASE WHEN refused IS NULL THEN 'pull' ELSE 'snapshot' END),
                skipped_in_flight = skipped_in_flight OR ${IN_FLIGHT}
            WHERE order_id = ?`,
      params: [o.id],
    },
  ];
}

function shift(s: Shift): SqlStatement {
  // Like an order: a shift this device opened or closed and has not pushed (`shift_pending`) is
  // newer than the server's copy, so a pull or snapshot never puts the old one back.
  return {
    sql: `INSERT OR REPLACE INTO pos_shift (id, status, doc)
          SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM shift_pending WHERE shift_id = ?)`,
    params: [s.id, s.status, json(s), s.id],
  };
}

function cashMovement(c: CashMovement): SqlStatement {
  return {
    sql: `INSERT OR REPLACE INTO pos_cash_movement (id, shift_id, doc)
          SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM cash_pending WHERE movement_id = ?)`,
    params: [c.id, c.shift_id, json(c), c.id],
  };
}

function deletions(table: string, ids: readonly string[] | undefined): SqlStatement[] {
  return (ids ?? []).map((rowId) => ({
    sql: `DELETE FROM ${table} WHERE id = ?`,
    params: [rowId],
  }));
}

/**
 * Every table emptied but the orders this device wrote and the server has not confirmed, with
 * the push on its way: those are sales, and only the server's confirmation removes them (#143).
 */
const PENDING_TABLES: ReadonlySet<string> = new Set([
  'order_pending',
  'push_batch',
  'shift_pending',
  'cash_pending',
  'cash_batch',
]);

const emptyAll = (): SqlStatement[] =>
  DATA_TABLES.flatMap((table): SqlStatement[] => {
    // The new snapshot passes over each of these orders (or leaves it out), and no cursor before
    // it is kept: when its push is confirmed with nothing newer written, only another snapshot
    // brings the server's copy (#720).
    if (table === 'order_pending') {
      return [
        {
          sql: `UPDATE order_pending SET skipped = 'snapshot',
                  skipped_in_flight = skipped_in_flight OR ${IN_FLIGHT}`,
        },
      ];
    }
    if (PENDING_TABLES.has(table)) return [];
    if (table === 'pos_shift') {
      return [
        { sql: `DELETE FROM pos_shift WHERE id NOT IN (SELECT shift_id FROM shift_pending)` },
      ];
    }
    if (table === 'pos_cash_movement') {
      return [
        {
          sql: `DELETE FROM pos_cash_movement
                 WHERE id NOT IN (SELECT movement_id FROM cash_pending)`,
        },
      ];
    }
    if (table === 'pos_order') {
      return [
        { sql: `DELETE FROM pos_order WHERE id NOT IN (SELECT order_id FROM order_pending)` },
      ];
    }
    return [{ sql: `DELETE FROM ${table}` }];
  });

/**
 * A pull brings every order the server merged, open or not. The device keeps at least what a
 * snapshot would bring (`open_orders` and `shift_orders`, pos-core `orders_of_open_shifts`),
 * for the open shifts' counts (#675). An order that is closed or cancelled goes unless a
 * payment of it is
 * - into a shift the device holds as open, or
 * - one whose drawer the device cannot tell (`drawer_of`): taken after its shift's close (by
 *   `>=`: `julianday` keeps milliseconds only), or into a shift the device does not hold. Its
 *   drawer may be an open shift, or one that opens later within the reach, so it stays while
 *   a shift is open (of the named shift's register when the device holds that shift, else any),
 *   or until the server's clock is past that reach.
 * A superset of the server's rule. It runs on the page that ends the pull (`has_more` false),
 * when every shift up to the cursor is in (a shift changed after its orders comes on a later
 * page), in that page's transaction and after its shifts. `json_each` and `julianday` are
 * SQLite's own, on every driver.
 */
// An order in `order_pending` (this device's changes the server has not confirmed, pushed or
// not: `outbox.ts` removes the row only on the server's answer) is never pruned.
/** pos-core `NEXT_DRAWER_REACH`: the most calendar days a closed shift's next drawer may be. */
const DRAWER_REACH_DAYS = 14;

function pruneOrders(serverTime: string): SqlStatement {
  return {
    sql: `DELETE FROM pos_order
          WHERE status IN ('closed', 'cancelled')
            AND id NOT IN (SELECT order_id FROM order_pending)
            AND NOT EXISTS (
              SELECT 1 FROM json_each(pos_order.doc, '$.payments') AS payment
              LEFT JOIN pos_shift AS named
                ON named.id = json_extract(payment.value, '$.shift_id')
              WHERE named.status = 'open'
                 OR ((named.id IS NULL
                      OR julianday(json_extract(payment.value, '$.created_at'))
                         >= julianday(json_extract(named.doc, '$.close.at')))
                     AND (EXISTS (SELECT 1 FROM pos_shift AS live
                                  WHERE live.status = 'open'
                                    AND (named.id IS NULL
                                         OR json_extract(live.doc, '$.device_id')
                                            = json_extract(named.doc, '$.device_id')))
                          OR julianday(?) - julianday(json_extract(payment.value, '$.created_at'))
                             <= ?)))`,
    // +2: a cutoff or time-zone change may put the next drawer hours past 15 days (#697).
    params: [serverTime, DRAWER_REACH_DAYS + 2],
  };
}

/**
 * A closed shift goes, with its cash movements, once it closed more than the reach (with the
 * orders' margin) before the server's clock and no order the device keeps has a payment that
 * names it (#697). Open and recent closed shifts stay: they may be the drawer of a payment still
 * to come. Runs after `pruneOrders`, on the same page.
 */
function pruneShifts(serverTime: string): SqlStatement[] {
  const old = `status = 'closed'
    AND julianday(?) - julianday(json_extract(doc, '$.close.at')) > ?
    AND id NOT IN (SELECT shift_id FROM shift_pending)
    AND id NOT IN (SELECT m.shift_id FROM cash_pending p JOIN pos_cash_movement m
                   ON m.id = p.movement_id)
    AND NOT EXISTS (
      SELECT 1 FROM pos_order, json_each(pos_order.doc, '$.payments') AS payment
      WHERE json_extract(payment.value, '$.shift_id') = pos_shift.id)`;
  const params = [serverTime, DRAWER_REACH_DAYS + 2];
  return [
    {
      // Like an order (`pruneOrders`): what this device wrote and the server has not confirmed
      // (`shift_pending`, `cash_pending`, refused ones too) is never pruned, whatever the
      // server's clock says (#748). A waiting movement keeps its shift as well.
      sql: `DELETE FROM pos_cash_movement
            WHERE id NOT IN (SELECT movement_id FROM cash_pending)
              AND shift_id IN (SELECT id FROM pos_shift WHERE ${old})`,
      params,
    },
    { sql: `DELETE FROM pos_shift WHERE ${old}`, params },
  ];
}

/**
 * The location's data, whole: everything the device held before goes in the same transaction,
 * except sales written here that the server has not confirmed. Those of another location (the
 * tablet was paired elsewhere since) stay too, off this location's floor (`readFloor`), and go
 * when it is paired there again (`outbox.ts`). The sync engine pushes before it asks for one.
 */
export async function applySnapshot(db: LocalDb, snapshot: PosSnapshot): Promise<void> {
  await db.batch([
    ...emptyAll(),
    ...snapshot.menu_categories.map(category),
    ...snapshot.menu_items.map(menuItem),
    ...snapshot.modifier_groups.map(named('modifier_group')),
    ...snapshot.areas.map(named('area')),
    ...snapshot.tables.map(floorTable),
    ...snapshot.stations.map(named('station')),
    ...snapshot.staff.map(staff),
    ...snapshot.open_orders.map(order),
    ...snapshot.shift_orders.map(order),
    ...snapshot.open_shifts.map(shift),
    ...(snapshot.payment_shifts ?? []).map(shift),
    ...snapshot.cash_movements.map(cashMovement),
    state('location', json(snapshot.location)),
    state('settings', json(snapshot.settings)),
    state('tenant', json(snapshot.tenant)),
    state('snapshot_at', snapshot.generated_at),
    state('location_id', snapshot.location.id),
    state('cursor', snapshot.cursor),
  ]);
}

/** One page of a pull, with its cursor. Refused on a device that holds no snapshot. */
export async function applyPull(db: LocalDb, page: PullResponse): Promise<void> {
  if ((await readHeld(db)) === null) throw new Error('A pull needs a snapshot first.');
  const c = page.changes;
  // The server lists each id once per page; deletions go last, as the contract's "then".
  await db.batch([
    ...(c.menu_categories?.upserts ?? []).map(category),
    ...(c.menu_items?.upserts ?? []).map(menuItem),
    ...(c.modifier_groups?.upserts ?? []).map(named('modifier_group')),
    ...(c.areas?.upserts ?? []).map(named('area')),
    ...(c.tables?.upserts ?? []).map(floorTable),
    ...(c.stations?.upserts ?? []).map(named('station')),
    ...(c.staff?.upserts ?? []).map(staff),
    ...(c.orders ?? []).flatMap(pulledOrder),
    ...(c.shifts ?? []).map(shift),
    ...(c.cash_movements ?? []).map(cashMovement),
    ...deletions('menu_category', c.menu_categories?.deleted_ids),
    ...deletions('menu_item', c.menu_items?.deleted_ids),
    ...deletions('modifier_group', c.modifier_groups?.deleted_ids),
    ...deletions('area', c.areas?.deleted_ids),
    ...deletions('floor_table', c.tables?.deleted_ids),
    ...deletions('station', c.stations?.deleted_ids),
    ...deletions('staff', c.staff?.deleted_ids),
    ...(c.location ? [state('location', json(c.location))] : []),
    ...(c.settings ? [state('settings', json(c.settings))] : []),
    ...(page.has_more ? [] : [pruneOrders(page.server_time), ...pruneShifts(page.server_time)]),
    state('cursor', page.cursor),
  ]);
}

/** Whose data the device holds and its cursor; null when it holds none. */
export async function readHeld(db: LocalDb): Promise<Held | null> {
  const rows = await db.query(
    `SELECT key, value FROM local_state WHERE key IN ('location_id', 'cursor')`,
  );
  const value = (key: string) => rows.find((row) => row.key === key)?.value;
  const locationId = value('location_id');
  const cursor = value('cursor');
  return typeof locationId === 'string' && typeof cursor === 'string'
    ? { locationId, cursor }
    : null;
}

/**
 * Where the next pull starts, read after the push (which may send it back, #720); null when
 * the device has no cursor or a confirmed push needs a new snapshot (`snapshot_due`).
 */
export async function readCursor(db: LocalDb): Promise<string | null> {
  const rows = await db.query(
    `SELECT key, value FROM local_state WHERE key IN ('cursor', 'snapshot_due')`,
  );
  if (rows.some((row) => row.key === 'snapshot_due')) return null;
  const cursor = rows.find((row) => row.key === 'cursor')?.value;
  return typeof cursor === 'string' ? cursor : null;
}

/**
 * The tablet left its location: nothing of it stays on the device but the sales the server has
 * not confirmed (the menu, the staff, the floor and the server's orders go). The sync engine
 * says how many stayed (`forget`).
 */
export async function clearLocal(db: LocalDb): Promise<void> {
  await db.batch(emptyAll());
}
