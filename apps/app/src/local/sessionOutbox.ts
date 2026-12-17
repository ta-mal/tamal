import { newIdempotencyKey, type PinSession, type PushResult } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';

/**
 * The PIN sessions this device wrote (`pin_session_pending`) and the server has not confirmed
 * (contract 5.7). A session is "this person typed their PIN on this tablet at this instant"; the
 * server needs it to know who made the changes of that time, so without it every sale, void and
 * discount of the waiter is held as `identity_unverified` (#168).
 *
 * A session never changes, so there is no revision and no saved batch: a push that is repeated
 * after a lost answer carries the same ids under a new key, and the server answers `unchanged`.
 * Sessions go before the cash and the orders of the same cycle (`push.ts`).
 */

/** Contract 5.3: at most 200 PIN sessions in a push. */
export const MAX_SESSIONS_IN_A_PUSH = 200;

const CONFIRMING: ReadonlySet<string> = new Set(['applied', 'merged', 'unchanged']);
const MAX_REFUSAL_CHARS = 500;

export interface SessionBatch {
  key: string;
  sessions: PinSession[];
  /** More wait than this batch carries: push again after it. */
  more: boolean;
}

export interface SessionSettleReport {
  confirmed: number;
  refused: number;
  /** Refused for the location the push came from (`wrong_location`): they stay waiting. */
  misplaced: number;
  /** The answer said nothing about them, or with an outcome unknown here: they stay waiting. */
  unanswered: number;
}

/** Writes a session down, in the same moment a PIN is accepted. Writing it twice changes nothing. */
export async function saveSession(db: LocalDb, session: PinSession, nowMs: number): Promise<void> {
  await db.batch([
    {
      sql: `INSERT OR IGNORE INTO pin_session_pending (id, doc, queued_at) VALUES (?, ?, ?)`,
      params: [session.id, JSON.stringify(session), nowMs],
    },
  ]);
}

export async function sessionsWaiting(db: LocalDb): Promise<number> {
  const rows = await db.query(
    `SELECT COUNT(*) AS n FROM pin_session_pending WHERE refused IS NULL`,
  );
  return Number(rows[0]?.n ?? 0);
}

/** The next push of sessions, or null when none waits. */
export async function nextSessionBatch(db: LocalDb): Promise<SessionBatch | null> {
  const rows = await db.query(
    `SELECT doc FROM pin_session_pending WHERE refused IS NULL ORDER BY queued_at, id LIMIT ?`,
    [MAX_SESSIONS_IN_A_PUSH + 1],
  );
  if (rows.length === 0) return null;
  return {
    key: newIdempotencyKey(),
    sessions: rows
      .slice(0, MAX_SESSIONS_IN_A_PUSH)
      .map((r) => JSON.parse(String(r.doc)) as PinSession),
    more: rows.length > MAX_SESSIONS_IN_A_PUSH,
  };
}

/**
 * What the server answered, in one transaction. A confirmed session goes; one the server
 * rejected is marked and not offered again, except for `wrong_location`; one not answered stays.
 */
export async function settleSessions(
  db: LocalDb,
  batch: SessionBatch,
  results: readonly PushResult[],
  deviceId?: string,
): Promise<SessionSettleReport> {
  const sent = new Set(batch.sessions.map((s) => s.id));
  const deviceOf = new Map(batch.sessions.map((s) => [s.id, s.device_id]));
  const answered = new Set<string>();
  const report: SessionSettleReport = { confirmed: 0, refused: 0, misplaced: 0, unanswered: 0 };
  const statements: SqlStatement[] = [];
  for (const result of results) {
    if (result.entity !== 'pin_session' || !sent.has(result.id) || answered.has(result.id))
      continue;
    answered.add(result.id);
    const otherPairing =
      result.code === 'wrong_device' &&
      deviceId !== undefined &&
      deviceOf.get(result.id) !== deviceId;
    if (
      result.outcome === 'rejected' &&
      (result.code === 'wrong_location' || (result.code === 'wrong_device' && !otherPairing))
    ) {
      // The push was of a place or a device this tablet is not paired to (a pairing problem, the
      // same for the orders that wait; a `wrong_device` of the whole push shows as this on every
      // session): the session is still good once the pairing is fixed, so it waits.
      report.misplaced += 1;
    } else if (result.outcome === 'rejected') {
      // Also a `wrong_device` for a session written under another device id (an earlier pairing
      // of this tablet): it can never be accepted, and left waiting it would crowd newer
      // sessions out of the 200 of a push.
      report.refused += 1;
      const words = `${result.code ?? 'rejected'}: ${result.message ?? ''}`
        .trim()
        .slice(0, MAX_REFUSAL_CHARS);
      statements.push({
        sql: `UPDATE pin_session_pending SET refused = ? WHERE id = ?`,
        params: [words, result.id],
      });
    } else if (CONFIRMING.has(result.outcome)) {
      report.confirmed += 1;
      statements.push({ sql: `DELETE FROM pin_session_pending WHERE id = ?`, params: [result.id] });
    } else {
      answered.delete(result.id);
    }
  }
  report.unanswered = sent.size - answered.size;
  if (statements.length > 0) await db.batch(statements);
  return report;
}
