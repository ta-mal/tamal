import {
  type CashMovement,
  newIdempotencyKey,
  type PushResult,
  type Shift,
} from '@tamal/api-client';
import type { LocalDb, SqlStatement, SqlValue } from '../db/types';
import { pruneStaleShifts } from './apply';
import { digestOf } from './outbox';
import { notifyWrite } from './writes';
import { askAgain, dropRefetchFrom, unpin, WAITING_SHIFTS } from './refetch';

/**
 * The cash shifts and movements this device wrote and the server has not confirmed
 * (`shift_pending`, `cash_pending`), and the one push on its way (`cash_batch`): the twin of
 * `outbox.ts` for orders, with the same promises.
 *
 * - **Written down before it is sent.** A batch is saved with a fingerprint of its documents
 *   and its `Idempotency-Key`; until it is settled the same documents go under the same key.
 * - **Nothing confirmed that was not sent.** A shift row goes only while its revision is the one
 *   that was sent (opened, then closed while the push was on its way: the close still waits).
 * - A movement is append-only, so it has no revision.
 *
 * Only documents of the location the tablet is paired to go. The server takes shifts first,
 * then movements, so a movement of a shift in the same push is never "not here yet".
 */

/**
 * TM-2264: where a recount keeps the shift as it was before it (`local_state`), until the server
 * answers it. A refusal `needs_second_manager` stored nothing, so the shift goes back to it: the
 * corte shows the first count the server kept, never the refused recount. Nothing of the shift
 * waits any more (its row goes, so pulls bring the server's copy again, a manager's fix too);
 * what the server said stays under `recountRefusedKey` for the corte and the next recount.
 */
export const recountBeforeKey = (shiftId: string): string => `recount_before:${shiftId}`;
export const recountRefusedKey = (shiftId: string): string => `recount_refused:${shiftId}`;
const SECOND_MANAGER = 'needs_second_manager';

const waitsWithStash = (shiftId: string, rev: number): { sql: string; params: SqlValue[] } => ({
  sql: `EXISTS (SELECT 1 FROM local_state WHERE key = ?)
        AND EXISTS (SELECT 1 FROM shift_pending WHERE shift_id = ? AND rev = ?)`,
  params: [recountBeforeKey(shiftId), shiftId, rev],
});

/**
 * The refused recount undone while its revision still waits and the shift before it is kept:
 * the shift put back, the server's words kept, the cursor or a snapshot asked again as for an
 * answer that wrote nothing (`askAgain`), and the row gone. Without a kept shift, the refusal
 * stays on the row like any other.
 */
function undoRefusedRecount(shiftId: string, rev: number, words: string): SqlStatement[] {
  const when = waitsWithStash(shiftId, rev);
  return [
    {
      sql: `UPDATE pos_shift SET doc = (SELECT value FROM local_state WHERE key = ?)
            WHERE id = ? AND ${when.sql}`,
      params: [recountBeforeKey(shiftId), shiftId, ...when.params],
    },
    {
      sql: `INSERT OR REPLACE INTO local_state (key, value) SELECT ?, ? WHERE ${when.sql}`,
      params: [recountRefusedKey(shiftId), words, ...when.params],
    },
    ...askAgain(WAITING_SHIFTS, shiftId, rev, 'unchanged'),
    {
      sql: `DELETE FROM shift_pending WHERE shift_id = ? AND rev = ? AND ${when.sql}`,
      params: [shiftId, rev, ...when.params],
    },
  ];
}

const forgetBeforeRecount = (shiftId: string): SqlStatement => ({
  sql: `DELETE FROM local_state WHERE key = ?`,
  params: [recountBeforeKey(shiftId)],
});

/** Contract 5.3: at most 50 shifts and 200 movements in a push. */
export const MAX_SHIFTS_IN_A_PUSH = 50;
export const MAX_MOVEMENTS_IN_A_PUSH = 200;

export interface CashBatch {
  key: string;
  shifts: Shift[];
  movements: CashMovement[];
  sent: { shifts: { id: string; rev: number }[]; movements: string[] };
  more: boolean;
}

export interface CashSettleReport {
  confirmed: number;
  refused: number;
  /** Refused for this device or location: they stay waiting. */
  misplaced: number;
  /** The answer said nothing about them, or with an outcome unknown here: they stay waiting. */
  unanswered: number;
}

const CONFIRMING: ReadonlySet<string> = new Set(['applied', 'merged', 'unchanged']);
const MISPLACED: ReadonlySet<string> = new Set(['wrong_device', 'wrong_location']);
const MAX_REFUSAL_CHARS = 500;

interface Taken {
  shifts: { id: string; rev: number; doc: string }[];
  movements: { id: string; doc: string }[];
  totalShifts: number;
  totalMovements: number;
}

const SHIFTS = `SELECT p.shift_id AS id, p.rev, s.doc FROM shift_pending p
                  JOIN pos_shift s ON s.id = p.shift_id
                 WHERE p.refused IS NULL AND json_extract(s.doc, '$.location_id') = ?`;
const MOVEMENTS = `SELECT p.movement_id AS id, m.doc FROM cash_pending p
                     JOIN pos_cash_movement m ON m.id = p.movement_id
                     JOIN pos_shift s ON s.id = m.shift_id
                    WHERE p.refused IS NULL AND json_extract(s.doc, '$.location_id') = ?`;

async function count(db: LocalDb, select: string, locationId: string): Promise<number> {
  const rows = await db.query(`SELECT COUNT(*) AS n FROM (${select})`, [locationId]);
  return Number(rows[0]?.n ?? 0);
}

async function take(db: LocalDb, locationId: string): Promise<Taken> {
  const shifts = await db.query(`${SHIFTS} ORDER BY p.queued_at, p.shift_id LIMIT ?`, [
    locationId,
    MAX_SHIFTS_IN_A_PUSH,
  ]);
  // TODO: #1526 a clock stepped back sorts a correction before its receipt (held as a manager's)
  const movements = await db.query(`${MOVEMENTS} ORDER BY p.queued_at, p.movement_id LIMIT ?`, [
    locationId,
    MAX_MOVEMENTS_IN_A_PUSH,
  ]);
  return {
    shifts: shifts.map((r) => ({ id: String(r.id), rev: Number(r.rev), doc: String(r.doc) })),
    movements: movements.map((r) => ({ id: String(r.id), doc: String(r.doc) })),
    totalShifts: await count(db, SHIFTS, locationId),
    totalMovements: await count(db, MOVEMENTS, locationId),
  };
}

const fingerprint = (t: Taken): string =>
  digestOf([
    ...t.shifts.map((s) => `s:${s.id}:${String(s.rev)}:${s.doc}`),
    ...t.movements.map((m) => `m:${m.id}:${m.doc}`),
  ]);

/** The next cash push, or null when nothing of this location waits. */
export async function nextCashBatch(
  db: LocalDb,
  locationId: string,
  nowMs: number,
): Promise<CashBatch | null> {
  const taken = await take(db, locationId);
  if (taken.shifts.length === 0 && taken.movements.length === 0) return null;
  const digest = fingerprint(taken);
  const [held] = await db.query(`SELECT key, digest FROM cash_batch`);
  let key: string;
  if (held !== undefined && String(held.digest) === digest) {
    key = String(held.key);
  } else {
    key = newIdempotencyKey();
    await db.batch([
      {
        sql: `INSERT OR REPLACE INTO cash_batch (slot, key, digest, sent, created_ms)
              VALUES (1, ?, ?, ?, ?)`,
        params: [
          key,
          digest,
          JSON.stringify({
            shifts: taken.shifts.map(({ id, rev }) => ({ id, rev })),
            movements: taken.movements.map((m) => m.id),
          }),
          nowMs,
        ],
      },
    ]);
  }
  return {
    key,
    shifts: taken.shifts.map((s) => JSON.parse(s.doc) as Shift),
    movements: taken.movements.map((m) => JSON.parse(m.doc) as CashMovement),
    sent: {
      shifts: taken.shifts.map(({ id, rev }) => ({ id, rev })),
      movements: taken.movements.map((m) => m.id),
    },
    more: taken.totalShifts > taken.shifts.length || taken.totalMovements > taken.movements.length,
  };
}

/**
 * What the server answered, in one transaction; the batch is forgotten. A confirmed shift whose
 * server copy a pull or a snapshot passed over asks for it again when the server wrote nothing
 * newer, and one refused, misplaced or unanswered stops holding the place to go back to, as
 * orders do (`refetch.ts`, #734).
 */
export async function settleCash(
  db: LocalDb,
  batch: CashBatch,
  results: readonly PushResult[],
): Promise<CashSettleReport> {
  const shiftRev = new Map(batch.sent.shifts.map((s) => [s.id, s.rev]));
  const movementIds = new Set(batch.sent.movements);
  const answered = new Set<string>();
  const report: CashSettleReport = { confirmed: 0, refused: 0, misplaced: 0, unanswered: 0 };
  const statements: SqlStatement[] = [{ sql: `DELETE FROM cash_batch` }];
  for (const result of results) {
    const isShift = result.entity === 'shift' && shiftRev.has(result.id);
    const isMovement = result.entity === 'cash_movement' && movementIds.has(result.id);
    const mark = `${result.entity}:${result.id}`;
    if ((!isShift && !isMovement) || answered.has(mark)) continue;
    answered.add(mark);
    const rev = shiftRev.get(result.id) ?? 0;
    if (result.outcome === 'rejected' && MISPLACED.has(result.code ?? '')) {
      report.misplaced += 1;
      if (isShift) {
        statements.push(
          {
            sql: `UPDATE shift_pending SET misplaced = ? WHERE shift_id = ? AND rev = ?`,
            params: [result.code ?? 'wrong_device', result.id, rev],
          },
          unpin(WAITING_SHIFTS, result.id),
        );
      }
    } else if (result.outcome === 'rejected') {
      report.refused += 1;
      const words = `${result.code ?? 'rejected'}: ${result.message ?? ''}`
        .trim()
        .slice(0, MAX_REFUSAL_CHARS);
      statements.push(
        ...(isShift
          ? [
              {
                sql: `UPDATE shift_pending SET refused = ? WHERE shift_id = ? AND rev = ?`,
                params: [words, result.id, rev],
              },
              unpin(WAITING_SHIFTS, result.id, rev),
              ...(result.code === SECOND_MANAGER ? undoRefusedRecount(result.id, rev, words) : []),
              forgetBeforeRecount(result.id),
            ]
          : [
              {
                sql: `UPDATE cash_pending SET refused = ? WHERE movement_id = ?`,
                params: [words, result.id],
              },
            ]),
      );
    } else if (CONFIRMING.has(result.outcome)) {
      report.confirmed += 1;
      statements.push(
        ...(isShift
          ? [
              // A pull or a snapshot may have passed over the server's copy while this revision
              // waited: ask again if the server wrote nothing newer (`refetch.ts`, #734).
              ...askAgain(WAITING_SHIFTS, result.id, rev, result.outcome),
              {
                sql: `DELETE FROM shift_pending WHERE shift_id = ? AND rev = ?`,
                params: [result.id, rev],
              },
              forgetBeforeRecount(result.id),
            ]
          : [
              // #1502: the flags the server gave it (an answer `unchanged` carries the stored
              // ones too), since a write-off it held writes off nothing (`writeOffStands`)
              {
                sql: `UPDATE pos_cash_movement SET doc = json_set(doc, '$.flags', json(?))
                      WHERE id = ?`,
                params: [JSON.stringify(result.flags ?? []), result.id],
              },
              { sql: `DELETE FROM cash_pending WHERE movement_id = ?`, params: [result.id] },
            ]),
      );
    } else {
      answered.delete(mark);
    }
  }
  report.unanswered = shiftRev.size + movementIds.size - answered.size;
  // A shift left unanswered may wait for a long time: it stops holding the place to go back to.
  for (const id of shiftRev.keys()) {
    if (!answered.has(`shift:${id}`)) statements.push(unpin(WAITING_SHIFTS, id));
  }
  statements.push(dropRefetchFrom());
  // A stale shift (#755) goes once its last waiting movement is confirmed (#763).
  statements.push(...pruneStaleShifts());
  await db.batch(statements);
  // A mark of its own changes no count: the corte reads again to say why a recount waits (#1019).
  // TM-2264: a refused recount put the first count back, so the corte reads the shift again.
  if (report.misplaced > 0 || report.refused > 0) notifyWrite();
  return report;
}

/**
 * A cash push of this location is on its way: sent, not answered, and carrying a SHIFT that
 * still waits (`pushOnItsWay`'s twin; a snapshot marks a waiting shift `skipped_in_flight`, but
 * never touches a waiting movement: `applySnapshot` and the prune keep every `cash_pending`
 * row and its shift, so a batch of only movements does not hold it, #802; a batch of another location does not count, and neither
 * does one whose documents were confirmed some other way). `settleCash` and a `409` clear the
 * batch; one that fails for good stays, so the engine puts the snapshot off only a few cycles.
 */
export async function cashPushOnItsWay(db: LocalDb, locationId: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT 1 FROM cash_batch, json_each(cash_batch.sent, '$.shifts') AS sent
       JOIN shift_pending p ON p.shift_id = json_extract(sent.value, '$.id')
       JOIN pos_shift s ON s.id = p.shift_id
      WHERE json_extract(s.doc, '$.location_id') = ?
     LIMIT 1`,
    [locationId],
  );
  return rows.length > 0;
}

/** Forgets the batch on its way, never its documents: the next one gets a new key. */
export async function forgetCashBatch(db: LocalDb): Promise<void> {
  await db.batch([{ sql: `DELETE FROM cash_batch` }]);
}
