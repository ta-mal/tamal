import type { PushEntity, PushRequest, PushResult } from '@tamal/api-client';
import { uuidv7 } from '@tamal/pos-documents';
import type { SqlValue } from '../db/types';
import { type Core, tags, type Tx } from './core';
import { DOCUMENT_TABLE, stored, type Stored } from './rows';

/**
 * The pending queue, and the one push that is on its way.
 *
 * Every command of the write layer leaves a row in `outbox`, in the transaction that saved
 * the change: which document, and at which revision. A row means "the server has not
 * confirmed this revision". There is one row per document however many times it changed,
 * because a push sends the whole document (contract section 5.3, rule 9).
 *
 * The loop that sends them is `push.ts`. It asks three things of this file:
 *
 *   const batch = await outbox.next();                 // what to send, and under which key
 *   const answer = await api.call('pushPosChanges', ...batch.request, batch.key);
 *   await outbox.settle(batch, answer.results);        // confirmed rows go away
 *
 * **One batch at a time, written down before it is sent.** `next` saves which documents it
 * handed out, at which revision, with a fingerprint of their content and a key
 * (`outbox_batch`). Until that batch is settled, `next` hands out the same documents under
 * the same key, however many times it is asked and whether or not the app was killed in
 * between: the server can recognise a repeat by the key alone. A batch whose documents
 * changed since (a person edited one, a pull merged another device's lines into one) is
 * forgotten and a new one is made, with a new key.
 *
 * **Nothing confirmed that was not sent.** `settle` only removes a row whose revision is
 * still the one that was sent: a document that changed again while the push was on its way
 * stays pending and goes in the next batch.
 */

/** One document that was sent: enough to match the server's answer to what is waiting. */
export interface SentDocument {
  entity: PushEntity;
  id: string;
  /** The revision that was sent. */
  rev: number;
}

export interface PushBatch {
  /**
   * The `Idempotency-Key` of this batch: the same for every attempt at sending these very
   * documents, also after the app was closed and opened again.
   */
  key: string;
  /** The documents of one push, as the contract wants them: at most 50, 200 and 200. */
  request: Required<Pick<PushRequest, 'shifts' | 'orders' | 'cash_movements'>>;
  sent: SentDocument[];
  /** The size of the documents on the wire, in bytes. */
  bytes: number;
  /** How many times this batch was sent with no answer. */
  attempts: number;
  /** True when more is waiting than this batch carries: push again after this one. */
  more: boolean;
}

/** How much one batch may carry. A batch always carries at least one document. */
export interface BatchLimits {
  maxDocuments: number;
  maxBytes: number;
}

/**
 * Half a megabyte and a hundred documents: a full service of a busy restaurant in three or
 * four requests, each small enough to get through a weak connection in a few seconds.
 */
export const BATCH_LIMITS: BatchLimits = { maxDocuments: 100, maxBytes: 512 * 1024 };

/** The most one push may carry (`PushRequest`). */
const LIMITS: Readonly<Record<PushEntity, number>> = { shift: 50, order: 200, cash_movement: 200 };

/** What the server said about a document is kept this long for a manager to read. */
const KEEP_FLAGS_MS = 14 * 24 * 60 * 60 * 1000;

export interface SettleReport {
  /** Documents the server has now, as they were sent. */
  confirmed: number;
  /** Documents the server refused: kept, marked, for a person to see. */
  refused: number;
  /** Documents the server stored and flagged for a manager. */
  flagged: number;
  /** Documents the answer said nothing about: they stay waiting. */
  unanswered: number;
}

export interface Outbox {
  /**
   * The next documents to push, or null when nothing waits. The same batch, with the same
   * key, until it is settled or its documents change.
   *
   * In a batch: the shifts that are open first, then orders and cash movements, the ones
   * whose change has waited longest first, then the shifts that were closed. A closed shift
   * waits until every payment and cash movement of it has gone, or goes with them (contract
   * section 5.3, rule 11): the server marks a payment that arrives after its shift was
   * closed. Documents the server refused are left out until they change again.
   */
  next(limits?: Partial<BatchLimits>): Promise<PushBatch | null>;
  /**
   * What the server answered. `applied`, `merged` and `unchanged` confirm the revision that
   * was sent, and their flags are kept for a manager. `rejected` is kept, with the server's
   * message, and is not sent again until the document changes or a person asks: it is a bug
   * to report, never a sale to drop.
   */
  settle(batch: PushBatch, results: readonly PushResult[]): Promise<SettleReport>;
  /** The push got no answer, or the server failed: the rows stay, counted. */
  attempted(batch: PushBatch): Promise<void>;
  /**
   * The server answered that the push itself is not valid (a `422`): a bug in the app. The
   * rows stay and are marked, so the loop does not send the same push for ever. The loop
   * first narrows the batch down to the one document that is wrong (`push.ts`).
   */
  refuse(batch: PushBatch, message: string): Promise<void>;
  /** Forgets the batch on its way, not its documents: the next one gets a new key. */
  release(): Promise<void>;
  /**
   * A person asks for refused documents to be sent again (after an update of the app, or
   * because support said so). All of them, or one. Answers how many.
   */
  retryRefused(only?: { entity: PushEntity; id: string }): Promise<number>;
}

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

const encoder = new TextEncoder();
/** The size of a text on the wire. */
const bytesOf = (text: string): number => encoder.encode(text).length;

interface Waiting {
  entity: PushEntity;
  id: string;
  rev: number;
  sinceMs: number;
  doc: string;
  bytes: number;
}

const keyOf = (entity: PushEntity, id: string): string => `${entity}:${id}`;

function waitingOf(entity: PushEntity, row: Record<string, unknown>): Waiting {
  const doc = String(row.doc);
  return {
    entity,
    id: String(row.id),
    rev: Number(row.rev),
    sinceMs: Number(row.since_ms),
    doc,
    bytes: bytesOf(doc),
  };
}

/** The documents of one kind that wait, oldest change first. */
async function waiting(tx: Tx, entity: PushEntity, limit: number): Promise<Waiting[]> {
  const rows = await tx.query(
    `SELECT o.id, o.rev, o.since_ms, d.doc FROM outbox o JOIN ${DOCUMENT_TABLE[entity]} d ON d.id = o.id
      WHERE o.entity = ? AND o.error IS NULL ORDER BY o.since_ms, o.id LIMIT ?`,
    [entity, limit],
  );
  return rows.map((row) => waitingOf(entity, row));
}

/** Which shifts each waiting order (by its payments) and cash movement points at. */
async function shiftsPointedAt(tx: Tx): Promise<Map<string, Set<string>>> {
  const refs = new Map<string, Set<string>>();
  const note = (key: string, shiftId: string) => {
    const known = refs.get(key);
    if (known === undefined) refs.set(key, new Set([shiftId]));
    else known.add(shiftId);
  };
  const orders = await tx.query(
    `SELECT o.id, p.shift_id FROM outbox o JOIN pos_payment p ON p.order_id = o.id
      WHERE o.entity = 'order' AND o.error IS NULL GROUP BY o.id, p.shift_id`,
  );
  for (const row of orders) note(keyOf('order', String(row.id)), String(row.shift_id));
  const cash = await tx.query(
    `SELECT o.id, d.shift_id FROM outbox o JOIN pos_cash_movement d ON d.id = o.id
      WHERE o.entity = 'cash_movement' AND o.error IS NULL`,
  );
  for (const row of cash) note(keyOf('cash_movement', String(row.id)), String(row.shift_id));
  return refs;
}

async function countWaiting(tx: Tx): Promise<number> {
  const rows = await tx.query(`SELECT COUNT(*) AS waiting FROM outbox WHERE error IS NULL`);
  return Number(rows[0]?.waiting ?? 0);
}

function batchOf(
  key: string,
  attempts: number,
  taken: readonly Waiting[],
  total: number,
): PushBatch {
  const of = <E extends PushEntity>(entity: E): Stored[E][] =>
    taken.filter((each) => each.entity === entity).map((each) => stored(entity, each.doc));
  return {
    key,
    request: { shifts: of('shift'), orders: of('order'), cash_movements: of('cash_movement') },
    sent: taken.map(({ entity, id, rev }) => ({ entity, id, rev })),
    bytes: taken.reduce((sum, each) => sum + each.bytes, 0),
    attempts,
    more: total > taken.length,
  };
}

const fingerprint = (taken: readonly Waiting[]): string =>
  digestOf(taken.map((each) => `${each.entity}:${each.id}:${each.doc}`));

/** Chooses the documents of a new batch. Empty when nothing waits. */
async function choose(tx: Tx, max: BatchLimits): Promise<Waiting[]> {
  const shifts = await waiting(tx, 'shift', LIMITS.shift);
  const orders = await waiting(tx, 'order', LIMITS.order);
  const cash = await waiting(tx, 'cash_movement', LIMITS.cash_movement);
  // Only a day with a shift waiting needs to know who points at it.
  const refs = shifts.length === 0 ? new Map<string, Set<string>>() : await shiftsPointedAt(tx);

  const taken: Waiting[] = [];
  const inBatch = new Set<string>();
  let bytes = 0;
  const fits = (each: Waiting): boolean =>
    taken.length === 0 || (taken.length < max.maxDocuments && bytes + each.bytes <= max.maxBytes);
  const take = (each: Waiting): void => {
    taken.push(each);
    inBatch.add(keyOf(each.entity, each.id));
    bytes += each.bytes;
  };

  // 1. A shift that is open goes before anything that points at it.
  const closed: Waiting[] = [];
  const notYet = new Set<string>();
  for (const shift of shifts) {
    if (stored('shift', shift.doc).status !== 'open') closed.push(shift);
    else if (fits(shift)) take(shift);
    else notYet.add(shift.id);
  }

  // 2. Orders and cash movements, the oldest change first, until the batch is full.
  const rest = [...orders, ...cash].sort((a, b) => a.sinceMs - b.sinceMs || (a.id < b.id ? -1 : 1));
  for (const each of rest) {
    const pointsAt = refs.get(keyOf(each.entity, each.id));
    if (pointsAt !== undefined && [...pointsAt].some((shiftId) => notYet.has(shiftId))) continue;
    if (!fits(each)) break;
    take(each);
  }

  // 3. A closed shift goes once nothing that points at it is left behind.
  const leftBehind = new Set<string>();
  for (const [key, shiftIds] of refs) {
    if (inBatch.has(key)) continue;
    for (const shiftId of shiftIds) leftBehind.add(shiftId);
  }
  for (const shift of closed) {
    if (!leftBehind.has(shift.id) && fits(shift)) take(shift);
  }
  return taken;
}

interface Held {
  key: string;
  digest: string;
  docs: SentDocument[];
  attempts: number;
}

async function heldBatch(tx: Tx): Promise<Held | null> {
  const rows = await tx.query(`SELECT key, digest, docs, attempts FROM outbox_batch`);
  const [row] = rows;
  if (row === undefined) return null;
  const docs = (JSON.parse(String(row.docs)) as [PushEntity, string, number][]).map(
    ([entity, id, rev]) => ({ entity, id, rev }),
  );
  return { key: String(row.key), digest: String(row.digest), docs, attempts: Number(row.attempts) };
}

/** The documents of the batch on its way, if they are still what was sent. */
async function sameAgain(tx: Tx, held: Held, max: BatchLimits): Promise<Waiting[] | null> {
  // The loop asks for less after a push that was too much for the connection or the server.
  if (held.docs.length > max.maxDocuments) return null;
  const found = new Map<string, Waiting>();
  for (const entity of ['shift', 'order', 'cash_movement'] as const) {
    const ids = held.docs.filter((each) => each.entity === entity).map((each) => each.id);
    if (ids.length === 0) continue;
    const rows = await tx.query(
      `SELECT o.id, o.rev, o.since_ms, d.doc FROM outbox o JOIN ${DOCUMENT_TABLE[entity]} d ON d.id = o.id
        WHERE o.entity = ? AND o.error IS NULL AND o.id IN (${ids.map(() => '?').join(', ')})`,
      [entity, ...ids],
    );
    for (const row of rows) found.set(keyOf(entity, String(row.id)), waitingOf(entity, row));
  }
  const taken: Waiting[] = [];
  for (const sent of held.docs) {
    const now = found.get(keyOf(sent.entity, sent.id));
    if (now?.rev !== sent.rev) return null;
    taken.push(now);
  }
  return fingerprint(taken) === held.digest ? taken : null;
}

/** `entity = ? AND id IN (...)` for the documents of one kind in a batch. */
function eachKind(
  sent: readonly SentDocument[],
  statement: (
    entity: PushEntity,
    marks: string,
    ids: string[],
  ) => { sql: string; params: SqlValue[] },
): { sql: string; params: SqlValue[] }[] {
  return (['shift', 'order', 'cash_movement'] as const).flatMap((entity) => {
    const ids = sent.filter((each) => each.entity === entity).map((each) => each.id);
    return ids.length === 0 ? [] : [statement(entity, ids.map(() => '?').join(', '), ids)];
  });
}

export function createOutbox(core: Core): Outbox {
  return {
    async next(limits = {}) {
      const max = { ...BATCH_LIMITS, ...limits };
      // Asked every few seconds: a device with nothing to send does not take the write lock.
      const idle = await core.read({
        key: ['outbox', 'idle'],
        tags: [tags.outbox],
        run: async (db) => {
          const rows = await db.query(
            `SELECT (SELECT COUNT(*) FROM outbox WHERE error IS NULL) AS waiting,
                    (SELECT COUNT(*) FROM outbox_batch) AS held`,
          );
          return Number(rows[0]?.waiting ?? 0) === 0 && Number(rows[0]?.held ?? 0) === 0;
        },
      });
      if (idle) return null;

      return core.write(async (tx) => {
        const total = await countWaiting(tx);
        const held = await heldBatch(tx);
        if (held !== null) {
          const again = await sameAgain(tx, held, max);
          if (again !== null) return batchOf(held.key, held.attempts, again, total);
          tx.add({ sql: `DELETE FROM outbox_batch` });
        }
        const taken = await choose(tx, max);
        if (taken.length === 0) return null;
        const key = uuidv7(tx.nowMs);
        tx.add({
          sql: `INSERT INTO outbox_batch (slot, key, digest, docs, created_ms, attempts)
                VALUES (1, ?, ?, ?, ?, 0)`,
          params: [
            key,
            fingerprint(taken),
            JSON.stringify(taken.map((each) => [each.entity, each.id, each.rev])),
            tx.nowMs,
          ],
        });
        return batchOf(key, 0, taken, total);
      });
    },

    settle(batch, results) {
      return core.write((tx) => {
        const report: SettleReport = { confirmed: 0, refused: 0, flagged: 0, unanswered: 0 };
        const revOf = new Map(batch.sent.map((each) => [keyOf(each.entity, each.id), each.rev]));
        const answered = new Set<string>();
        for (const result of results) {
          const key = keyOf(result.entity, result.id);
          const rev = revOf.get(key);
          // An answer for something this push did not send, or the same answer twice.
          if (rev === undefined || answered.has(key)) continue;
          answered.add(key);
          if (result.outcome === 'rejected') {
            report.refused += 1;
            tx.add({
              sql: `UPDATE outbox SET error = ?, attempts = attempts + 1
                    WHERE entity = ? AND id = ? AND rev = ?`,
              params: [result.message ?? 'rejected', result.entity, result.id, rev],
            });
            continue;
          }
          report.confirmed += 1;
          tx.add({
            sql: `DELETE FROM outbox WHERE entity = ? AND id = ? AND rev = ?`,
            params: [result.entity, result.id, rev],
          });
          // The flags are those of the stored document after the merge: none means it is
          // right again, whatever was said before.
          const flags = result.flags ?? [];
          if (flags.length > 0) {
            report.flagged += 1;
            tx.add({
              sql: `INSERT OR REPLACE INTO outbox_flag (entity, id, flags, at_ms) VALUES (?, ?, ?, ?)`,
              params: [result.entity, result.id, flags.join(','), tx.nowMs],
            });
          } else {
            tx.add({
              sql: `DELETE FROM outbox_flag WHERE entity = ? AND id = ?`,
              params: [result.entity, result.id],
            });
          }
        }
        // A document the answer does not mention is not confirmed: it stays, counted.
        const silent = batch.sent.filter((each) => !answered.has(keyOf(each.entity, each.id)));
        report.unanswered = silent.length;
        tx.add(
          ...eachKind(silent, (entity, marks, ids) => ({
            sql: `UPDATE outbox SET attempts = attempts + 1 WHERE entity = ? AND id IN (${marks})`,
            params: [entity, ...ids],
          })),
          { sql: `DELETE FROM outbox_batch WHERE key = ?`, params: [batch.key] },
          { sql: `DELETE FROM outbox_flag WHERE at_ms < ?`, params: [tx.nowMs - KEEP_FLAGS_MS] },
        );
        tx.touch(tags.outbox);
        return Promise.resolve(report);
      });
    },

    attempted(batch) {
      // No tag is touched: nothing a screen shows changed, and a change of the outbox is
      // what wakes the loop up.
      return core.write((tx) => {
        tx.add(
          ...eachKind(batch.sent, (entity, marks, ids) => ({
            sql: `UPDATE outbox SET attempts = attempts + 1 WHERE entity = ? AND id IN (${marks})`,
            params: [entity, ...ids],
          })),
          {
            sql: `UPDATE outbox_batch SET attempts = attempts + 1 WHERE key = ?`,
            params: [batch.key],
          },
        );
        return Promise.resolve();
      });
    },

    refuse(batch, message) {
      return core.write((tx) => {
        for (const each of batch.sent) {
          tx.add({
            sql: `UPDATE outbox SET error = ?, attempts = attempts + 1
                  WHERE entity = ? AND id = ? AND rev = ?`,
            params: [message, each.entity, each.id, each.rev],
          });
        }
        tx.add({ sql: `DELETE FROM outbox_batch WHERE key = ?`, params: [batch.key] });
        tx.touch(tags.outbox);
        return Promise.resolve();
      });
    },

    release() {
      return core.write((tx) => {
        tx.add({ sql: `DELETE FROM outbox_batch` });
        return Promise.resolve();
      });
    },

    retryRefused(only) {
      return core.write(async (tx) => {
        const which = only === undefined ? '' : ` AND entity = ? AND id = ?`;
        const params = only === undefined ? [] : [only.entity, only.id];
        const rows = await tx.query(
          `SELECT COUNT(*) AS refused FROM outbox WHERE error IS NOT NULL${which}`,
          params,
        );
        const refused = Number(rows[0]?.refused ?? 0);
        if (refused === 0) return 0;
        tx.add({
          sql: `UPDATE outbox SET error = NULL, attempts = 0 WHERE error IS NOT NULL${which}`,
          params,
        });
        tx.touch(tags.outbox);
        return refused;
      });
    },
  };
}
