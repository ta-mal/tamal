import { newIdempotencyKey, type Order, type PushResult } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { askAgain, dropRefetchFrom, unpin, WAITING_ORDERS } from './refetch';

/**
 * The orders this device changed and the server has not confirmed (`order_pending`), and the
 * one push that is on its way (`push_batch`). The loop that sends them is `push.ts`:
 *
 *   const batch = await nextBatch(db, locationId, now);      // what to send, under which key
 *   const answer = await api.push(locationId, batch.orders, batch.key);
 *   await settle(db, batch, answer.results);                  // confirmed rows go away
 *
 * **Written down before it is sent.** `nextBatch` saves which revisions it handed out, with a
 * fingerprint of their documents and a key. Until that batch is settled it hands out the same
 * documents under the same key, after a lost answer or a killed app alike, so the server knows
 * a repeat by its key (contract 5.3, rule 9). A batch whose documents changed since is dropped
 * and a new one made, with a new key.
 *
 * **Nothing confirmed that was not sent.** `settle` removes a row only while its revision is
 * still the one that was sent: an order changed while its push was on the way stays waiting.
 *
 * Only orders of the location the tablet is paired to go: the server takes a device's work only
 * for its own location. Orders of another (a tablet paired elsewhere since) wait, counted, until
 * it is paired there again.
 */

/** One order that was sent, at the revision that was sent. */
export interface SentOrder {
  id: string;
  rev: number;
}

export interface PushBatch {
  /** The `Idempotency-Key`: the same for every try at these very documents. */
  key: string;
  orders: Order[];
  sent: SentOrder[];
  /** More waits than this batch carries: push again after it. */
  more: boolean;
  /**
   * The batch is orders joined in one action (client rule 17): halving it would cut them apart,
   * so a push too large for it is too large for them.
   */
  indivisible: boolean;
}

export interface SettleReport {
  /** Orders the server has now, as sent. */
  confirmed: number;
  /** Orders it refused: kept, marked, not sent again until they change. */
  refused: number;
  /** Orders it refused for this device or location (a pairing problem): they stay waiting. */
  misplaced: number;
  /** Ids of those, and how many of them were refused as `wrong_device` (the whole device). */
  misplacedIds: string[];
  wrongDevice: number;
  /** Orders the answer said nothing about, or with an outcome unknown here: they stay waiting. */
  unanswered: number;
  /** Ids of the orders that stay waiting after this answer (misplaced or unanswered). */
  stuck: string[];
}

export interface OutboxCounts {
  /** Orders of this location on their way to the server. */
  waiting: number;
  /** Orders of this location the server refused: kept on the device for a person to see. */
  refused: number;
  /**
   * Orders of another location (or of none, when not paired), refused or not: kept, not sent
   * from here.
   */
  elsewhere: number;
  /** Shifts and cash movements of this location on their way to the server (#832). */
  cashWaiting: number;
  /** Shifts and cash movements of this location the server refused: kept on the device. */
  cashRefused: number;
  /** Shifts and cash movements of another location (or of none), refused or not: kept here. */
  cashElsewhere: number;
  /** When the oldest change that has not reached the server was made, by the device's clock. */
  oldestQueuedAt: number | null;
}

/** Well under the contract's 200 orders and 1 MiB a push, for a weak connection. */
export const MAX_ORDERS_IN_A_PUSH = 100;
const MAX_BYTES = 512 * 1024;

const encoder = new TextEncoder();

/** A fingerprint of some texts: 16 hexadecimal digits. Not a secret, not a signature. */
export function digestOf(parts: readonly string[]): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const mix = (code: number) => {
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  };
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 1) mix(part.charCodeAt(index));
    mix(0x1f); // between two texts, so that ["ab", "c"] is not ["a", "bc"]
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0');
  return hex(h2) + hex(h1);
}

interface Waiting {
  id: string;
  rev: number;
  doc: string;
  queued: number;
  /** The order it was joined into (`merged_into_order_id`), if it was. */
  into: string | null;
}

const fingerprint = (taken: readonly Waiting[]): string =>
  digestOf(taken.map((each) => `${each.id}:${String(each.rev)}:${each.doc}`));

function waitingOf(row: Record<string, unknown>): Waiting {
  const doc = String(row.doc);
  const into = (JSON.parse(doc) as { merged_into_order_id?: string | null }).merged_into_order_id;
  return {
    id: String(row.id),
    rev: Number(row.rev),
    doc,
    queued: Number(row.queued),
    into: into ?? null,
  };
}

/** Waiting, not refused, of this location: one SELECT, so each rev matches its document. */
const WAITING = `SELECT p.order_id AS id, p.rev, o.doc, p.queued_at AS queued FROM order_pending p
                   JOIN pos_order o ON o.id = p.order_id
                  WHERE p.refused IS NULL AND json_extract(o.doc, '$.location_id') = ?`;

/** The clause that leaves out orders skipped for this cycle, and its parameters. */
function notSkipped(skip: ReadonlySet<string>): { sql: string; params: string[] } {
  if (skip.size === 0) return { sql: '', params: [] };
  const ids = [...skip];
  return { sql: ` AND p.order_id NOT IN (${ids.map(() => '?').join(', ')})`, params: ids };
}

async function countWaiting(
  db: LocalDb,
  locationId: string,
  skip: ReadonlySet<string>,
): Promise<number> {
  const left = notSkipped(skip);
  const rows = await db.query(`SELECT COUNT(*) AS n FROM (${WAITING}${left.sql})`, [
    locationId,
    ...left.params,
  ]);
  return Number(rows[0]?.n ?? 0);
}

async function heldAgain(
  db: LocalDb,
  locationId: string,
  maxOrders: number,
  skip: ReadonlySet<string>,
): Promise<{ key: string; taken: Waiting[] } | null> {
  const [held] = await db.query(`SELECT key, digest, sent FROM push_batch`);
  if (held === undefined) return null;
  const sent = JSON.parse(String(held.sent)) as SentOrder[];
  // Asked for fewer (a push too large is being halved): a new batch.
  if (sent.length === 0 || sent.length > maxOrders) return null;
  // An order skipped for this cycle is not sent again with it: a new batch.
  if (sent.some((each) => skip.has(each.id))) return null;
  const rows = await db.query(`${WAITING} AND p.order_id IN (${sent.map(() => '?').join(', ')})`, [
    locationId,
    ...sent.map((each) => each.id),
  ]);
  const found = new Map(rows.map((row) => [String(row.id), waitingOf(row)]));
  const taken: Waiting[] = [];
  for (const each of sent) {
    const now = found.get(each.id);
    if (now?.rev !== each.rev) return null;
    taken.push(now);
  }
  return fingerprint(taken) === String(held.digest) ? { key: String(held.key), taken } : null;
}

/** True when every order of the batch is joined to another of it (one `merge` action, rule 17). */
function oneJoin(taken: readonly Waiting[]): boolean {
  if (taken.length < 2) return false;
  const reached = new Set<string>([taken[0]?.id ?? '']);
  for (let grew = true; grew;) {
    grew = false;
    for (const each of taken) {
      if (reached.has(each.id)) continue;
      // Joined to one reached, or one reached is joined to it.
      const linked =
        (each.into !== null && reached.has(each.into)) ||
        taken.some((other) => reached.has(other.id) && other.into === each.id);
      if (linked) {
        reached.add(each.id);
        grew = true;
      }
    }
  }
  return reached.size === taken.length;
}

function batchOf(key: string, taken: readonly Waiting[], total: number): PushBatch {
  return {
    key,
    orders: taken.map((each) => JSON.parse(each.doc) as Order),
    sent: taken.map(({ id, rev }) => ({ id, rev })),
    more: total > taken.length,
    indivisible: oneJoin(taken),
  };
}

/**
 * The waiting orders joined to `first`, directly or through others (client rule 17: a join is
 * one action, so its orders go in one push), in queue order. Skipped ones are included: a unit
 * with an order skipped for the cycle is skipped whole.
 */
function unitOf(pool: ReadonlyMap<string, Waiting>, first: Waiting): Waiting[] {
  const members = new Map<string, Waiting>([[first.id, first]]);
  const open = [first];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const linked = [
      ...(next.into === null ? [] : [pool.get(next.into)]),
      ...[...pool.values()].filter((other) => other.into === next.id),
    ];
    for (const each of linked) {
      if (each === undefined || members.has(each.id)) continue;
      members.set(each.id, each);
      open.push(each);
    }
  }
  return [...members.values()].sort((a, b) => a.queued - b.queued || (a.id < b.id ? -1 : 1));
}

/**
 * Every waiting order that was joined into another, and the orders they were joined into: what
 * `unitOf` walks, read once per batch instead of once per order it visits.
 */
async function joinedPool(db: LocalDb, locationId: string): Promise<Map<string, Waiting>> {
  // One statement, so a join saved while it runs is seen whole or not at all (#929).
  const rows = await db.query(
    `${WAITING} AND (json_extract(o.doc, '$.merged_into_order_id') IS NOT NULL
        OR p.order_id IN (SELECT json_extract(j.doc, '$.merged_into_order_id') FROM pos_order j
                            JOIN order_pending q ON q.order_id = j.id
                           WHERE q.refused IS NULL
                             AND json_extract(j.doc, '$.merged_into_order_id') IS NOT NULL))`,
    [locationId],
  );
  return new Map(rows.map((row) => [String(row.id), waitingOf(row)]));
}

/**
 * The next orders to push, or null when nothing waits: the batch on its way while its documents
 * are unchanged, else the orders that waited longest, up to `maxOrders` and half a megabyte
 * (always at least one).
 */
export async function nextBatch(
  db: LocalDb,
  locationId: string,
  nowMs: number,
  maxOrders = MAX_ORDERS_IN_A_PUSH,
  skip: ReadonlySet<string> = new Set(),
): Promise<PushBatch | null> {
  const total = await countWaiting(db, locationId, skip);
  const held = await heldAgain(db, locationId, maxOrders, skip);
  if (held !== null) return batchOf(held.key, held.taken, total);
  const left = notSkipped(skip);
  const taken: Waiting[] = [];
  const seen = new Set<string>();
  const takenIds = new Set<string>();
  let bytes = 0;
  let full = false;
  // Whole units, longest waiting first: an order joined to others goes with them or not at all
  // (rule 17), so a limit stops before a unit it does not hold, never inside one. The first unit
  // always goes, however large.
  for (let offset = 0; !full; offset += maxOrders) {
    const rows = await db.query(
      `${WAITING}${left.sql} ORDER BY p.queued_at, p.order_id LIMIT ? OFFSET ?`,
      [locationId, ...left.params, maxOrders, offset],
    );
    // Read after the page, with the page's own orders replaced by what it holds now: a join saved
    // between the two reads is seen whole, never half (#929). `db.batch` writes both orders at once.
    const pool = await joinedPool(db, locationId);
    for (const row of rows) {
      const read = waitingOf(row);
      if (seen.has(read.id)) continue;
      const first = pool.get(read.id) ?? read;
      const unit = unitOf(pool, first);
      // A join saved after an earlier page was read reaches an order already taken with its older
      // document: this push ends here, and the order, changed since, waits for the next one.
      if (unit.some((each) => takenIds.has(each.id))) {
        full = true;
        break;
      }
      for (const each of unit) seen.add(each.id);
      if (unit.some((each) => skip.has(each.id))) continue;
      const size = unit.reduce((sum, each) => sum + encoder.encode(each.doc).length, 0);
      if (
        taken.length > 0 &&
        (taken.length + unit.length > maxOrders || bytes + size > MAX_BYTES)
      ) {
        full = true;
        break;
      }
      taken.push(...unit);
      for (const each of unit) takenIds.add(each.id);
      bytes += size;
      if (taken.length >= maxOrders) full = true;
      if (full) break;
    }
    if (rows.length < maxOrders) break;
  }
  // Nothing of this location waits. A batch of another location's orders stays for when the
  // tablet is paired there again.
  if (taken.length === 0) return null;
  const key = newIdempotencyKey();
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO push_batch (slot, key, digest, sent, created_ms)
            VALUES (1, ?, ?, ?, ?)`,
      params: [
        key,
        fingerprint(taken),
        JSON.stringify(taken.map(({ id, rev }) => ({ id, rev }))),
        nowMs,
      ],
    },
  ]);
  return batchOf(key, taken, total);
}

/** Outcomes that say the server holds the revision that was sent. */
const CONFIRMING: ReadonlySet<string> = new Set(['applied', 'merged', 'unchanged']);
/** Refusals of where the push came from, not of the order: it stays waiting. */
const MISPLACED: ReadonlySet<string> = new Set(['wrong_device', 'wrong_location']);
/** The server's words are for a developer; a bound keeps a broken server from filling the disk. */
const MAX_REFUSAL_CHARS = 500;

/**
 * What the server answered, in one transaction. `applied`, `merged` and `unchanged` confirm the
 * revision that was sent; when a page passed over that order's server copy and the server wrote
 * nothing newer, they send the next pull back before that page (or ask for a snapshot), so the
 * copy comes again (#720). An order refused, misplaced or left unanswered stops holding the
 * place to go back to (`unpin`, `refetch.ts`). `rejected` (`invalid`, `out_of_range`) is kept, marked with the
 * server's code and message, and is not sent again until the order changes. `rejected` for the
 * device or the location (`misplaced`), an outcome this app does not know, or no answer at all
 * leave the order waiting. The batch is forgotten.
 */
// TODO: #143 keep each result's flags for a manager (contract 5.3, rule 13), never the waiter.
// TODO: #704 show refused orders to a manager and send them again after an app update.
export async function settle(
  db: LocalDb,
  batch: PushBatch,
  results: readonly PushResult[],
): Promise<SettleReport> {
  const revOf = new Map(batch.sent.map((each) => [each.id, each.rev]));
  const answered = new Set<string>();
  const report: SettleReport = {
    confirmed: 0,
    refused: 0,
    misplaced: 0,
    misplacedIds: [],
    wrongDevice: 0,
    unanswered: 0,
    stuck: [],
  };
  const statements: SqlStatement[] = [{ sql: `DELETE FROM push_batch` }];
  for (const result of results) {
    const rev = revOf.get(result.id);
    // An answer for something this push did not carry, or the same answer twice.
    if (result.entity !== 'order' || rev === undefined || answered.has(result.id)) continue;
    answered.add(result.id);
    if (result.outcome === 'rejected' && MISPLACED.has(result.code ?? '')) {
      report.misplaced += 1;
      if (result.code === 'wrong_device') report.wrongDevice += 1;
      report.misplacedIds.push(result.id);
      report.stuck.push(result.id);
      statements.push(unpin(WAITING_ORDERS, result.id));
    } else if (result.outcome === 'rejected') {
      report.refused += 1;
      const words = `${result.code ?? 'rejected'}: ${result.message ?? ''}`.trim();
      statements.push(
        {
          sql: `UPDATE order_pending SET refused = ? WHERE order_id = ? AND rev = ?`,
          params: [words.slice(0, MAX_REFUSAL_CHARS), result.id, rev],
        },
        unpin(WAITING_ORDERS, result.id, rev),
      );
    } else if (CONFIRMING.has(result.outcome)) {
      report.confirmed += 1;
      // A pull or a snapshot may have passed over the server's copy while this revision
      // waited: ask again if the server wrote nothing newer (`refetch.ts`, #720).
      statements.push(...askAgain(WAITING_ORDERS, result.id, rev, result.outcome));
      statements.push({
        sql: `DELETE FROM order_pending WHERE order_id = ? AND rev = ?`,
        params: [result.id, rev],
      });
    } else {
      answered.delete(result.id);
    }
  }
  report.unanswered = batch.sent.length - answered.size;
  for (const each of batch.sent) {
    if (answered.has(each.id)) continue;
    report.stuck.push(each.id);
    statements.push(unpin(WAITING_ORDERS, each.id));
  }
  statements.push(dropRefetchFrom());
  await db.batch(statements);
  return report;
}

/**
 * Orders too large to push even alone: they wait until edited, so they stop holding the page to
 * go back to (#735), as a refused one does.
 */
export async function unpinOrders(db: LocalDb, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.batch([...ids.map((id) => unpin(WAITING_ORDERS, id)), dropRefetchFrom()]);
}

/**
 * A push of this location's orders is on its way: sent, not answered. (A batch of another
 * location, kept for when the tablet is paired there again, does not count.)
 */
export async function pushOnItsWay(db: LocalDb, locationId: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM push_batch, json_each(push_batch.sent) AS sent
       JOIN order_pending p ON p.order_id = json_extract(sent.value, '$.id')
       JOIN pos_order o ON o.id = p.order_id
      WHERE json_extract(o.doc, '$.location_id') = ? LIMIT 1`,
    [locationId],
  );
  return rows.length > 0;
}

/** Forgets the batch on its way, never its orders: the next one gets a new key. */
export async function forgetBatch(db: LocalDb): Promise<void> {
  await db.batch([{ sql: `DELETE FROM push_batch` }]);
}

/**
 * What waits, for the screen; `locationId` null (not paired) counts every row of a known
 * location as elsewhere. A row whose location is not known (its order or shift is not held) is
 * never hidden as elsewhere: it counts as waiting, paired or not, for orders, shifts and cash
 * alike (#966). TM-1568: a refused row is counted as refused only for its own location (or an
 * unknown one); another location's counts as elsewhere, so "No se pudo subir" on this location's
 * chip is about this location. Every row is still counted once.
 */
export async function readOutbox(db: LocalDb, locationId: string | null): Promise<OutboxCounts> {
  const [row] = await db.query(
    `SELECT
       COALESCE(SUM(p.refused IS NULL AND (json_extract(o.doc, '$.location_id') IS NULL
         OR json_extract(o.doc, '$.location_id') IS ?)), 0) AS waiting,
       COALESCE(SUM(p.refused IS NOT NULL AND (json_extract(o.doc, '$.location_id') IS NULL
         OR json_extract(o.doc, '$.location_id') IS ?)), 0) AS refused,
       COALESCE(SUM(json_extract(o.doc, '$.location_id') IS NOT NULL
         AND json_extract(o.doc, '$.location_id') IS NOT ?), 0) AS elsewhere,
       MIN(CASE WHEN p.refused IS NULL AND (json_extract(o.doc, '$.location_id') IS NULL
         OR json_extract(o.doc, '$.location_id') IS ?) THEN p.queued_at END) AS oldest
     FROM order_pending p LEFT JOIN pos_order o ON o.id = p.order_id`,
    [locationId, locationId, locationId, locationId],
  );
  // #832: the shifts this device opened or closed and the cash movements it wrote wait in the
  // same way (`shift_pending`, `cash_pending`); a movement's location is its shift's.
  const [cash] = await db.query(
    `SELECT
       COALESCE(SUM(refused IS NULL AND (loc IS NULL OR loc IS ?)), 0) AS waiting,
       COALESCE(SUM(refused IS NOT NULL AND (loc IS NULL OR loc IS ?)), 0) AS refused,
       COALESCE(SUM(loc IS NOT NULL AND loc IS NOT ?), 0) AS elsewhere,
       MIN(CASE WHEN refused IS NULL AND (loc IS NULL OR loc IS ?) THEN queued_at END) AS oldest
     FROM (
       SELECT p.refused AS refused, json_extract(s.doc, '$.location_id') AS loc,
              p.queued_at AS queued_at
         FROM shift_pending p LEFT JOIN pos_shift s ON s.id = p.shift_id
       UNION ALL
       SELECT p.refused, json_extract(s.doc, '$.location_id'), p.queued_at
         FROM cash_pending p
         LEFT JOIN pos_cash_movement m ON m.id = p.movement_id
         LEFT JOIN pos_shift s ON s.id = m.shift_id
     )`,
    [locationId, locationId, locationId, locationId],
  );
  const times = [row?.oldest, cash?.oldest]
    .filter((t) => t !== null && t !== undefined)
    .map(Number);
  return {
    waiting: Number(row?.waiting ?? 0),
    refused: Number(row?.refused ?? 0),
    elsewhere: Number(row?.elsewhere ?? 0),
    cashWaiting: Number(cash?.waiting ?? 0),
    cashRefused: Number(cash?.refused ?? 0),
    cashElsewhere: Number(cash?.elsewhere ?? 0),
    oldestQueuedAt: times.length === 0 ? null : Math.min(...times),
  };
}
