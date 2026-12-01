import type {
  CashMovement,
  Order,
  PosSnapshot,
  PullResponse,
  PushEntity,
  Shift,
} from '@tamal/api-client';
import { mergeOrder, mergeShift, PosError } from '@tamal/pos-documents';
import type { SqlStatement } from '../db/types';
import { type Core, tags, type Tx } from './core';
import { ensureDevice, keepCounterAbove } from './device';
import { readState, readStateText } from './queries';
import {
  type Catalog,
  CATALOG_KINDS,
  type CatalogKind,
  clearCatalog,
  deleteCatalog,
  deleteOrder,
  DOCUMENT_TABLE,
  expectRev,
  insertCashMovement,
  insertOrder,
  insertShift,
  putCatalog,
  putPayments,
  putState,
  stored,
  updateCashMovement,
  updateOrder,
  updateShift,
} from './rows';

/**
 * What the server sends, into the local database: a snapshot, or one page of a pull. Each is
 * ONE transaction that also moves the cursor, so the device holds either everything a page
 * brought and the cursor after it, or none of it and the cursor before it. Killed anywhere,
 * the next run asks for the same page again, and applying a page twice changes nothing.
 *
 * What happens to a document the server sends (contract section 5.3, rules 4 and 10):
 * - The device has no changes of its own waiting for it: the server's document replaces the
 *   device's, as it came. It is what every device converges on.
 * - The device has changes that were not confirmed yet (a row in the outbox): nothing of them
 *   may be lost, so the two are merged with the server's own rules (`mergeOrder`), and the
 *   result stays pending. The screen shows the other device's lines at once; the next push
 *   sends the merged document, and the server ends with exactly it.
 * - The two cannot be merged here (an amount beyond what the contract carries): the device's
 *   version stays as it is, still pending, and the problem is reported. The server will say
 *   the same when the push arrives.
 */

export interface ApplyReport {
  orders: number;
  shifts: number;
  cashMovements: number;
  /** Documents merged with changes of this device that were still waiting. */
  merged: number;
  /** Ids the device could not merge and kept as they were. */
  failed: string[];
}

interface Held {
  doc: string;
  rev: number;
  /** The outbox `rev` when the document has changes waiting, else null. */
  pending: number | null;
}

/** What the device holds for these ids, in one read per kind of document. */
async function held(
  tx: Tx,
  entity: PushEntity,
  ids: readonly string[],
): Promise<Map<string, Held>> {
  const found = new Map<string, Held>();
  const table = DOCUMENT_TABLE[entity];
  // In slices, so the number of `?` stays far below what any SQLite build allows.
  for (let start = 0; start < ids.length; start += 200) {
    const slice = ids.slice(start, start + 200);
    const marks = slice.map(() => '?').join(', ');
    const rows = await tx.query(
      `SELECT d.id, d.doc, d.local_rev,
              (SELECT o.rev FROM outbox o WHERE o.entity = '${entity}' AND o.id = d.id) AS pending
         FROM ${table} d WHERE d.id IN (${marks})`,
      slice,
    );
    for (const row of rows) {
      found.set(String(row.id), {
        doc: String(row.doc),
        rev: Number(row.local_rev),
        pending: row.pending == null ? null : Number(row.pending),
      });
    }
  }
  return found;
}

/** The last version of each id, in the order they came: a page may name a document twice. */
function lastOfEach<T extends { id: string }>(documents: readonly T[]): T[] {
  return [...new Map(documents.map((document) => [document.id, document])).values()];
}

/**
 * @param empty the tables are being emptied in this same transaction: nothing is held.
 */
async function applyOrders(
  tx: Tx,
  orders: readonly Order[],
  report: ApplyReport,
  empty = false,
): Promise<void> {
  const incoming = lastOfEach(orders);
  if (incoming.length === 0) return;
  const ids = incoming.map((order) => order.id);
  const have = empty ? new Map<string, Held>() : await held(tx, 'order', ids);
  // What the server said about an order this device sent (`outbox_flag`, for a manager): the
  // order as it arrives now is the server's latest word on it.
  const said = new Map(
    (await tx.query(`SELECT id, flags FROM outbox_flag WHERE entity = 'order'`)).map((row) => [
      String(row.id),
      String(row.flags),
    ]),
  );
  for (const server of incoming) {
    const before = said.get(server.id);
    const flags = (server.flags ?? []).join(',');
    if (before !== undefined && before !== flags) {
      tx.add(
        flags === ''
          ? {
              sql: `DELETE FROM outbox_flag WHERE entity = 'order' AND id = ?`,
              params: [server.id],
            }
          : {
              sql: `UPDATE outbox_flag SET flags = ? WHERE entity = 'order' AND id = ?`,
              params: [flags, server.id],
            },
      );
      tx.touch(tags.outbox);
    }
    const mine = have.get(server.id);
    if (mine === undefined) {
      tx.add(insertOrder(server, 0), ...putPayments(server));
    } else if (mine.pending === null) {
      // The same document again (a page asked for twice, a snapshot of what did not change):
      // nothing to write, and nobody to tell.
      if (JSON.stringify(server) === mine.doc) continue;
      const before = stored('order', mine.doc);
      tx.add(
        expectRev('order', server.id, mine.rev),
        updateOrder(server, mine.rev),
        ...putPayments(server, before),
      );
    } else {
      const local = stored('order', mine.doc);
      let merged: Order;
      try {
        merged = mergeOrder(server, local);
      } catch {
        report.failed.push(server.id);
        continue;
      }
      report.merged += 1;
      // `local_rev` stays: the outbox still names this revision, and the merged document
      // holds everything that revision held.
      tx.add(
        expectRev('order', server.id, mine.rev),
        updateOrder(merged, mine.rev),
        ...putPayments(merged, local),
      );
    }
    report.orders += 1;
    tx.touch(tags.orders, tags.order(server.id), tags.cash);
  }
}

async function applyShifts(
  tx: Tx,
  shifts: readonly Shift[],
  report: ApplyReport,
  { empty = false }: { empty?: boolean } = {},
): Promise<void> {
  const incoming = lastOfEach(shifts);
  if (incoming.length === 0) return;
  const ids = incoming.map((shift) => shift.id);
  const have = empty ? new Map<string, Held>() : await held(tx, 'shift', ids);
  for (const server of incoming) {
    const mine = have.get(server.id);
    if (mine === undefined) {
      // A pull brings a shift from the day it is opened: everything after it follows. A
      // snapshot brings an open shift with what it is made of (its cash movements and the
      // orders already paid in it), so both are seen whole (see `seen_whole`).
      tx.add(insertShift(server, 0, true));
    } else {
      if (mine.pending === null && JSON.stringify(server) === mine.doc) continue;
      const merged = mine.pending === null ? server : mergeShift(server, stored('shift', mine.doc));
      if (mine.pending !== null) report.merged += 1;
      tx.add(expectRev('shift', server.id, mine.rev), updateShift(merged, mine.rev));
    }
    report.shifts += 1;
    tx.touch(tags.shifts);
  }
}

async function applyCashMovements(
  tx: Tx,
  movements: readonly CashMovement[],
  report: ApplyReport,
): Promise<void> {
  const incoming = lastOfEach(movements);
  if (incoming.length === 0) return;
  const have = await held(
    tx,
    'cash_movement',
    incoming.map((movement) => movement.id),
  );
  for (const server of incoming) {
    const mine = have.get(server.id);
    // Append-only: the version the server has is the one, pending here or not.
    if (mine === undefined) tx.add(insertCashMovement(server, 0));
    else if (JSON.stringify(server) === mine.doc) continue;
    else tx.add(updateCashMovement(server, mine.rev));
    report.cashMovements += 1;
    tx.touch(tags.cash);
  }
}

function emptyReport(): ApplyReport {
  return { orders: 0, shifts: 0, cashMovements: 0, merged: 0, failed: [] };
}

/** The cursor moves with the changes it came with, in their transaction, never apart. */
function cursorAt(tx: Tx, cursor: string): SqlStatement[] {
  return [putState('cursor', cursor), putState('synced_at', new Date(tx.nowMs).toISOString())];
}

type Change<K extends CatalogKind> = { upserts?: Catalog[K][]; deleted_ids?: string[] } | undefined;

function applyCatalog<K extends CatalogKind>(tx: Tx, kind: K, change: Change<K>): void {
  const upserts = change?.upserts ?? [];
  const deleted = change?.deleted_ids ?? [];
  if (upserts.length + deleted.length === 0) return;
  // Deletes first: a row deleted and created again in one page ends up there.
  for (const id of deleted) tx.add(deleteCatalog(kind, id));
  for (const item of upserts) tx.add(putCatalog(kind, item));
  tx.touch(tags.catalog(kind));
}

/**
 * Replaces what the device knows of its location with a snapshot.
 *
 * The catalog, the settings and the cursor are replaced whole. The working documents are not
 * wiped: a snapshot carries the orders and shifts that are open, and what the open shifts are
 * made of (their cash movements, and the orders already paid in them: `shift_orders`), so
 * - what it brings is applied like a pull (replaced, or merged when changes are waiting);
 * - an open order or shift the device holds that the snapshot does not bring was closed or
 *   cancelled on the server while the device was away: it is removed, unless it has changes
 *   waiting, which are never dropped;
 * - what is closed stays for the day's lists, and what waits in the outbox stays untouched.
 *
 * The open shifts of the snapshot are "seen whole": the device holds every payment and every
 * cash movement of theirs, so its expected cash is the server's. Any other shift on the device
 * is marked as not seen whole: between the old cursor and this snapshot, payments and cash
 * movements of it may have happened that no pull will bring.
 *
 * A snapshot of another location than the one on the device replaces everything, and is
 * refused (`device_not_ready`) while changes of the first location are still waiting.
 */
export function applySnapshot(core: Core, snapshot: PosSnapshot): Promise<ApplyReport> {
  return core.write(async (tx) => {
    const report = emptyReport();
    const device = await ensureDevice(tx);

    const known = await readState(tx, 'location');
    const moved = known !== null && known.id !== snapshot.location.id;
    if (moved) {
      const waiting = await tx.query(`SELECT 1 AS waiting FROM outbox LIMIT 1`);
      if (waiting.length > 0) {
        throw new PosError(
          'device_not_ready',
          'changes made at another location are still waiting to be sent',
        );
      }
      tx.add(
        { sql: `DELETE FROM outbox_flag` },
        { sql: `DELETE FROM pos_payment` },
        { sql: `DELETE FROM pos_order` },
        { sql: `DELETE FROM pos_shift` },
        { sql: `DELETE FROM pos_cash_movement` },
      );
      tx.touch(tags.everything);
    }

    for (const kind of CATALOG_KINDS) {
      tx.add(clearCatalog(kind));
      tx.touch(tags.catalog(kind));
    }
    for (const item of snapshot.menu_categories) tx.add(putCatalog('menu_categories', item));
    for (const item of snapshot.menu_items) tx.add(putCatalog('menu_items', item));
    for (const item of snapshot.modifier_groups) tx.add(putCatalog('modifier_groups', item));
    for (const item of snapshot.areas) tx.add(putCatalog('areas', item));
    for (const item of snapshot.tables) tx.add(putCatalog('tables', item));
    for (const item of snapshot.stations) tx.add(putCatalog('stations', item));
    for (const item of snapshot.staff) tx.add(putCatalog('staff', item));

    if (!moved) {
      // Open here, nothing waiting, and not in the snapshot: no longer open on the server.
      // (One that was closed with a payment in an open shift comes in `shift_orders`.)
      const stillOpen = new Set(
        [...snapshot.open_orders, ...snapshot.shift_orders].map((order) => order.id),
      );
      const staleOrders = await tx.query(
        `SELECT id FROM pos_order WHERE status = 'open'
            AND id NOT IN (SELECT id FROM outbox WHERE entity = 'order')`,
      );
      for (const row of staleOrders) {
        const id = String(row.id);
        if (stillOpen.has(id)) continue;
        tx.add(...deleteOrder(id));
        tx.touch(tags.orders, tags.order(id), tags.cash);
      }
      const openShifts = new Set(snapshot.open_shifts.map((shift) => shift.id));
      const staleShifts = await tx.query(
        `SELECT id FROM pos_shift WHERE status = 'open'
            AND id NOT IN (SELECT id FROM outbox WHERE entity = 'shift')`,
      );
      for (const row of staleShifts) {
        const id = String(row.id);
        if (openShifts.has(id)) continue;
        tx.add({ sql: `DELETE FROM pos_shift WHERE id = ?`, params: [id] });
      }
      tx.add({ sql: `UPDATE pos_shift SET seen_whole = 0` });
    }

    const orders = [...snapshot.open_orders, ...snapshot.shift_orders];
    await applyShifts(tx, snapshot.open_shifts, report, { empty: moved });
    await applyOrders(tx, orders, report, moved);
    await applyCashMovements(tx, snapshot.cash_movements, report);
    await keepCounterAbove(tx, device, orders);
    for (const shift of snapshot.open_shifts) {
      tx.add({ sql: `UPDATE pos_shift SET seen_whole = 1 WHERE id = ?`, params: [shift.id] });
    }

    tx.add(
      putState('location', JSON.stringify(snapshot.location)),
      putState('settings', JSON.stringify(snapshot.settings)),
      putState('snapshot_at', new Date(tx.nowMs).toISOString()),
      ...cursorAt(tx, snapshot.cursor),
    );
    tx.touch(tags.state, tags.shifts, tags.cash);
    return report;
  });
}

/**
 * Applies one page of a pull, and moves the cursor to where the page ends.
 *
 * A page that answers `reset_required` carries nothing to apply and its cursor is not kept:
 * the caller takes a snapshot instead.
 */
export function applyPull(core: Core, page: PullResponse): Promise<ApplyReport> {
  return core.write(async (tx) => {
    const report = emptyReport();
    if (page.reset_required === true) return report;
    const { changes } = page;

    applyCatalog(tx, 'menu_categories', changes.menu_categories);
    applyCatalog(tx, 'menu_items', changes.menu_items);
    applyCatalog(tx, 'modifier_groups', changes.modifier_groups);
    applyCatalog(tx, 'areas', changes.areas);
    applyCatalog(tx, 'tables', changes.tables);
    applyCatalog(tx, 'stations', changes.stations);
    applyCatalog(tx, 'staff', changes.staff);
    if (changes.settings != null) {
      tx.add(putState('settings', JSON.stringify(changes.settings)));
      tx.touch(tags.state);
    }
    // A new receipt header, name, time zone or day cutoff: the location, whole.
    if (changes.location != null) {
      tx.add(putState('location', JSON.stringify(changes.location)));
      tx.touch(tags.state);
    }

    await applyShifts(tx, changes.shifts ?? [], report);
    await applyOrders(tx, changes.orders ?? [], report);
    await applyCashMovements(tx, changes.cash_movements ?? [], report);
    if ((changes.orders ?? []).length > 0) {
      await keepCounterAbove(tx, await ensureDevice(tx), changes.orders ?? []);
    }

    // A page that brought nothing and ends where it started is not written at all: a device
    // that is up to date asks every few seconds, and must not wear its disk doing so.
    const moved = page.cursor !== (await readStateText(tx, 'cursor'));
    if (moved || tx.pending() > 0) {
      tx.add(...cursorAt(tx, page.cursor));
      tx.touch(tags.state);
    }
    return report;
  });
}
