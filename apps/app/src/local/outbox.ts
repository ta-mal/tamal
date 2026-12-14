import { newIdempotencyKey, type Order, type PushResult } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';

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
  /** Orders the server refused: kept on the device for a person to see. */
  refused: number;
  /** Orders of another location (or of none, when not paired): kept, not sent from here. */
  elsewhere: number;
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
}

const fingerprint = (taken: readonly Waiting[]): string =>
  digestOf(taken.map((each) => `${each.id}:${String(each.rev)}:${each.doc}`));

function waitingOf(row: Record<string, unknown>): Waiting {
  return { id: String(row.id), rev: Number(row.rev), doc: String(row.doc) };
}

/** Waiting, not refused, of this location: one SELECT, so each rev matches its document. */
const WAITING = `SELECT p.order_id AS id, p.rev, o.doc FROM order_pending p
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

function batchOf(key: string, taken: readonly Waiting[], total: number): PushBatch {
  return {
    key,
    orders: taken.map((each) => JSON.parse(each.doc) as Order),
    sent: taken.map(({ id, rev }) => ({ id, rev })),
    more: total > taken.length,
  };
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
  const rows = await db.query(`${WAITING}${left.sql} ORDER BY p.queued_at, p.order_id LIMIT ?`, [
    locationId,
    ...left.params,
    maxOrders,
  ]);
  const taken: Waiting[] = [];
  let bytes = 0;
  for (const row of rows) {
    const each = waitingOf(row);
    const size = encoder.encode(each.doc).length;
    if (taken.length > 0 && bytes + size > MAX_BYTES) break;
    taken.push(each);
    bytes += size;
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
 * An order the server refused, refused for this device, or left unanswered may wait for a long
 * time: it stops holding `refetch_from` (the earliest page to go back to, `apply.ts`), so other
 * orders never go back that far for it. Its own copy then needs a snapshot, if a later push of
 * it writes nothing newer (#720). `rev`: only that revision (a refusal of an older one is moot).
 */
const unpin = (orderId: string, rev?: number): SqlStatement => ({
  sql: `UPDATE order_pending SET skipped = 'snapshot'
        WHERE order_id = ? AND skipped = 'pull' AND (? IS NULL OR rev = ?)`,
  params: [orderId, rev ?? null, rev ?? null],
});

/**
 * What the server answered, in one transaction. `applied`, `merged` and `unchanged` confirm the
 * revision that was sent; when a page passed over that order's server copy and the server wrote
 * nothing newer, they send the next pull back before that page (or ask for a snapshot), so the
 * copy comes again (#720). `rejected` (`invalid`, `out_of_range`) is kept, marked with the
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
      statements.push(unpin(result.id));
    } else if (result.outcome === 'rejected') {
      report.refused += 1;
      const words = `${result.code ?? 'rejected'}: ${result.message ?? ''}`.trim();
      statements.push(
        {
          sql: `UPDATE order_pending SET refused = ? WHERE order_id = ? AND rev = ?`,
          params: [words.slice(0, MAX_REFUSAL_CHARS), result.id, rev],
        },
        unpin(result.id, rev),
      );
    } else if (CONFIRMING.has(result.outcome)) {
      report.confirmed += 1;
      // A pull or a snapshot passed over the server's copy while this revision waited
      // (`apply.ts`). If the server wrote nothing newer than that copy, ask again so it comes
      // the usual way: after `unchanged`, or after any answer to a push that was out when the
      // copy was skipped (a replay may repeat an answer given before it, #726). Otherwise the
      // server wrote this push after the skip, and the next pull brings it (#720). The device
      // never merges copies itself.
      const waited = `EXISTS (
        SELECT 1 FROM order_pending WHERE order_id = ? AND rev = ? AND skipped = ?
          AND (? = 'unchanged' OR skipped_in_flight = 1))`;
      statements.push(
        {
          sql: `UPDATE local_state
                SET value = (SELECT value FROM local_state WHERE key = 'refetch_from')
                WHERE key = 'cursor'
                  AND EXISTS (SELECT 1 FROM local_state WHERE key = 'refetch_from')
                  AND ${waited}`,
          params: [result.id, rev, 'pull', result.outcome],
        },
        {
          sql: `INSERT OR REPLACE INTO local_state (key, value)
                SELECT 'snapshot_due', '1' WHERE ${waited}`,
          params: [result.id, rev, 'snapshot', result.outcome],
        },
      );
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
    statements.push(unpin(each.id));
  }
  // The earliest skipped page is kept while an order a pull skipped still waits: every other
  // one was skipped on that page or later, so going back there brings each of them.
  statements.push({
    sql: `DELETE FROM local_state WHERE key = 'refetch_from'
            AND NOT EXISTS (SELECT 1 FROM order_pending WHERE skipped = 'pull')`,
  });
  await db.batch(statements);
  return report;
}

/** Forgets the batch on its way, never its orders: the next one gets a new key. */
export async function forgetBatch(db: LocalDb): Promise<void> {
  await db.batch([{ sql: `DELETE FROM push_batch` }]);
}

/** What waits, for the screen; `locationId` null (not paired) counts everything as elsewhere. */
export async function readOutbox(db: LocalDb, locationId: string | null): Promise<OutboxCounts> {
  const [row] = await db.query(
    `SELECT
       COALESCE(SUM(p.refused IS NULL AND json_extract(o.doc, '$.location_id') IS ?), 0) AS waiting,
       COALESCE(SUM(p.refused IS NOT NULL), 0) AS refused,
       COALESCE(SUM(p.refused IS NULL AND json_extract(o.doc, '$.location_id') IS NOT ?), 0)
         AS elsewhere,
       MIN(p.queued_at) AS oldest
     FROM order_pending p LEFT JOIN pos_order o ON o.id = p.order_id`,
    [locationId, locationId],
  );
  const oldest = row?.oldest;
  return {
    waiting: Number(row?.waiting ?? 0),
    refused: Number(row?.refused ?? 0),
    elsewhere: Number(row?.elsewhere ?? 0),
    oldestQueuedAt: oldest === null || oldest === undefined ? null : Number(oldest),
  };
}
