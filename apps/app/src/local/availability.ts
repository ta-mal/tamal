import {
  type ApiError,
  isApiError,
  type ItemAvailability,
  type ItemAvailabilityRequest,
  type Location,
  type PinSession,
  type SoldOut,
  type SoldOutUntil,
} from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { type AuthorizedThing, type PinKeys, proveAuthorization } from '../pin/pinCrypto';
import { S } from '../strings';
import { shownAvailable, soldOutEndsAt } from './soldOutDay';

/**
 * A manager's mark of a dish "agotado" (or "hay de nuevo") written on this device (#1244,
 * contract section 5.11). The tablet shows it at once and keeps it, with the manager's proof,
 * in `availability_pending` until the server answers: with no network it waits, and goes with
 * the next push cycle. The server's clock rule decides two marks (the latest `changed_at`
 * wins), so a mark that lost is simply shown what stands.
 *
 * Only the dish's `is_available` in its menu document changes; a pull's older copy never
 * undoes a mark that waits (`keepMarks`).
 */

/** The one call a mark makes: the app's client with the tablet's device token. */
export type AvailabilityCall = (
  itemId: string,
  body: ItemAvailabilityRequest,
) => Promise<ItemAvailability>;

/**
 * The dish's document says what a mark says: used for the mark itself and for the server's
 * answer. #1728: `soldOut` (JSON or null) is who marked it, since when and when "Por hoy" ends.
 */
function showAs(itemId: string, available: boolean, soldOut: string | null): SqlStatement {
  return {
    sql: `UPDATE menu_item
            SET doc = json_set(doc, '$.is_available', json(?), '$.sold_out', json(?))
          WHERE id = ?`,
    params: [available ? 'true' : 'false', available ? null : soldOut, itemId],
  };
}

/**
 * Re-applies every mark that still waits on top of the menu documents a snapshot or a pull has
 * just written, so a server copy older than the mark never undoes it on the screen.
 */
export const keepMarks = (): SqlStatement => ({
  sql: `UPDATE menu_item SET doc = json_set(doc,
          '$.is_available', json(CASE
            (SELECT p.is_available FROM availability_pending p WHERE p.item_id = menu_item.id)
            WHEN 1 THEN 'true' ELSE 'false' END),
          '$.sold_out', json((SELECT CASE p.is_available WHEN 1 THEN NULL ELSE p.sold_out END
                              FROM availability_pending p WHERE p.item_id = menu_item.id)))
        WHERE id IN (SELECT item_id FROM availability_pending)`,
});

/**
 * #1728 (proposed, "agotado-por-hoy"): every dish whose mark "Por hoy" has ended by
 * `serverNowMs` (this tablet's estimate of the server's clock, never its own midnight) shows for
 * sale again, as the server already reads it. Nothing else changes: the next pull or snapshot
 * says the same. Run at each sync cycle, with or without network. Answers how many changed.
 */
export async function expireMarks(db: LocalDb, serverNowMs: number): Promise<number> {
  const rows = await db.query(
    `SELECT id, json_extract(doc, '$.sold_out.ends_at') AS ends_at FROM menu_item
      WHERE json_extract(doc, '$.is_available') = 0
        AND json_extract(doc, '$.sold_out.ends_at') IS NOT NULL`,
  );
  const ended = rows
    .filter((row) => shownAvailable(false, String(row.ends_at), serverNowMs))
    .map((row) => String(row.id));
  if (ended.length === 0) return 0;
  await db.batch(ended.map((itemId) => showAs(itemId, true, null)));
  markWrites.bump();
  return ended.length;
}

/** The marks leave with the location. */
export const clearMarks = (): SqlStatement => ({ sql: `DELETE FROM availability_pending` });

interface MarkBase {
  itemId: string;
  /** False: sold out. True: back. */
  isAvailable: boolean;
  /** This tablet: the proof is made for the device that asks (contract 5.7). */
  deviceId: string;
  /** The device's clock when the PIN was typed (or, #1664, the cook tapped): the fact's own clock. */
  nowMs: number;
  /**
   * #1728 (proposed, "agotado-por-hoy"): how long a sold-out mark lasts: "Por hoy" (`day_end`,
   * the default) or "Hasta que lo quite" (`removed`). Ignored on a back mark.
   */
  until?: SoldOutUntil;
}

/** Who stands behind a mark: a manager's PIN, or (#1664) the PIN session of a cook on Cocina. */
export type MarkInput = MarkBase &
  (
    | {
        /** The manager who typed their PIN; `keys` makes the one proof and is zeroed whatever happens. */
        authorizer: { staffId: string; keys: PinKeys };
        session?: undefined;
      }
    | {
        /**
         * #1664 (proposed, "cocina-agota"): the PIN session of the person at the screen, who
         * holds `pos.sold_out`. It goes to the server in place of a manager's proof. The mark is
         * never stamped before it started: the server would refuse it.
         */
        session: PinSession;
        authorizer?: undefined;
      }
  );

/** The clock of the last mark this tablet stamped on each dish since the app started, per database. */
// TODO: #1672 keep the last stamp per dish in the tablet's database, so it outlives a restart.
const stamped = new WeakMap<LocalDb, Map<string, number>>();

/** What the dish is as this device shows it; null when it is not on the menu. */
async function shown(db: LocalDb, itemId: string): Promise<boolean | null> {
  const [row] = await db.query(
    `SELECT json_extract(doc, '$.is_available') AS available FROM menu_item WHERE id = ?`,
    [itemId],
  );
  if (row === undefined) return null;
  return row.available !== 0; // absent: a dish is available unless it says otherwise
}

/** The subject a manager's proof of this mark signs (contract `proof_subject`). */
function proofSubject(available: boolean, until: SoldOutUntil): AuthorizedThing {
  if (available) return 'item_available';
  return until === 'removed' ? 'item_sold_out_kept' : 'item_sold_out';
}

/**
 * #1728: what this tablet shows of its own sold-out mark until the server answers: who, since,
 * and for "Por hoy" the start of the location's next business day (the server's own rule, the
 * shared vectors). A tablet with no location yet shows no end; the server's answer brings it.
 */
async function localSoldOut(
  db: LocalDb,
  changedMs: number,
  until: SoldOutUntil,
  by: string,
): Promise<SoldOut> {
  const since = new Date(changedMs).toISOString();
  let endsAt: string | null = null;
  if (until === 'day_end') {
    const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'location'`);
    if (row !== undefined) {
      // TODO: #1776 an unreadable location row should read as none, not throw
      const place = JSON.parse(String(row.value)) as Pick<
        Location,
        'timezone' | 'business_day_cutoff'
      >;
      endsAt = soldOutEndsAt(since, place.timezone, place.business_day_cutoff);
    }
  }
  return { since, ends_at: endsAt, by };
}

/**
 * Marks the dish on this device and keeps the mark for the server. Saved in one transaction with
 * the dish's new look, so a tablet killed in between has both or neither.
 */
export async function markAvailability(db: LocalDb, input: MarkInput): Promise<void> {
  let staffId: string;
  let proof = '';
  let session: string | null = null;
  let changedMs = Math.floor(input.nowMs);
  if (input.session !== undefined) {
    changedMs = Math.max(changedMs, Date.parse(input.session.started_at));
  }
  // Never at or before this tablet's last mark of the dish: a mark clamped to the PIN above (a
  // tablet running ahead) would tie with the next one, and sold out wins a tie, so "Deshacer"
  // would quietly keep it agotado.
  const mine = stamped.get(db) ?? new Map<string, number>();
  const [waiting] = await db.query(
    `SELECT changed_ms FROM availability_pending WHERE item_id = ?`,
    [input.itemId],
  );
  const last = Math.max(
    mine.get(input.itemId) ?? -Infinity,
    Number(waiting?.changed_ms ?? -Infinity),
  );
  if (changedMs <= last) changedMs = last + 1;
  const until: SoldOutUntil = input.until ?? 'day_end';
  if (input.session !== undefined) {
    staffId = input.session.staff_id;
    session = JSON.stringify(input.session);
  } else {
    const { keys } = input.authorizer;
    staffId = input.authorizer.staffId;
    try {
      proof = await proveAuthorization(
        keys,
        staffId,
        input.deviceId,
        proofSubject(input.isAvailable, until),
        input.itemId,
        changedMs,
      );
    } finally {
      keys.proofKey.fill(0);
    }
  }
  const was = await shown(db, input.itemId);
  if (was === null) throw new Error('This dish is not on the menu this tablet holds.');
  const soldOut = input.isAvailable
    ? null
    : JSON.stringify(await localSoldOut(db, changedMs, until, staffId));
  await db.batch([
    {
      // `was_available` stays what it was before the first unanswered mark of this dish.
      sql: `INSERT OR REPLACE INTO availability_pending
              (item_id, is_available, changed_ms, authorized_by, proof, pin_session,
               was_available, queued_at, until, sold_out)
            VALUES (?, ?, ?, ?, ?, ?,
                    COALESCE((SELECT was_available FROM availability_pending WHERE item_id = ?), ?),
                    ?, ?, ?)`,
      params: [
        input.itemId,
        input.isAvailable ? 1 : 0,
        changedMs,
        staffId,
        proof,
        session,
        input.itemId,
        was ? 1 : 0,
        input.nowMs,
        until,
        soldOut,
      ],
    },
    showAs(input.itemId, input.isAvailable, soldOut),
  ]);
  mine.set(input.itemId, changedMs);
  stamped.set(db, mine);
  markWrites.bump();
}

export async function marksWaiting(db: LocalDb): Promise<number> {
  const [row] = await db.query(`SELECT COUNT(*) AS n FROM availability_pending`);
  return Number(row?.n ?? 0);
}

/** An answer of the server that says this mark will never be taken: it is dropped. */
function refusal(error: unknown): boolean {
  // Any 4xx the server gave about this very mark (403, 404, 422 ...) is final; a 401 (the token),
  // a 408 and a 429 pass, so the mark waits.
  return (
    isApiError(error) &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 408, 429].includes(error.status)
  );
}

/** A counter that moves when a mark changes how a dish looks: the menu reads again (not on every order save). */
function counter() {
  let count = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getCount: (): number => count,
    bump: (): void => {
      count += 1;
      for (const listener of [...listeners]) listener();
    },
  };
}
export const markWrites = counter();

/** What the server refused of a mark, for the manager to read: the dish is back as it was. */
let refused: string | null = null;
const refusalListeners = new Set<() => void>();
export const refusals = {
  subscribe: (listener: () => void): (() => void) => {
    refusalListeners.add(listener);
    return () => {
      refusalListeners.delete(listener);
    };
  },
  get: (): string | null => refused,
  say: (message: string | null): void => {
    refused = message;
    for (const listener of [...refusalListeners]) listener();
  },
};

/**
 * Sends the marks that wait, oldest first, one at a time. A `200` (applied or not) is the
 * server's word: the dish is shown as it answers and the mark goes, unless a newer mark of the
 * same dish was made while this one was on its way. A `403` (the person may not any more, or
 * the proof does not check), `404` (the dish is not sold here) or `422` (the tablet's clock is
 * more than 5 minutes ahead of the server's) drops the mark and puts the
 * dish back as it was. Anything else (no network, a busy server) stops here and throws: the
 * mark waits for the next cycle.
 */
export async function pushMarks(db: LocalDb, put: AvailabilityCall): Promise<void> {
  const rows = await db.query(
    `SELECT item_id, is_available, changed_ms, authorized_by, proof, pin_session, was_available,
            until
       FROM availability_pending ORDER BY changed_ms, item_id`,
  );
  for (const row of rows) {
    const itemId = String(row.item_id);
    const changedMs = Number(row.changed_ms);
    const same = {
      sql: `DELETE FROM availability_pending WHERE item_id = ? AND changed_ms = ?`,
      params: [itemId, changedMs],
    };
    try {
      const available = Number(row.is_available) === 1;
      const until: SoldOutUntil = row.until === 'removed' ? 'removed' : 'day_end';
      const said = {
        is_available: available,
        changed_at: new Date(changedMs).toISOString(),
        // #1728: "Por hoy" or "Hasta que lo quite"; a back mark says nothing of it.
        ...(available ? {} : { until }),
      };
      // #1664: a cook's mark says who with her PIN session; a manager's with the proof.
      const answer = await put(
        itemId,
        row.pin_session != null
          ? { ...said, pin_session: JSON.parse(String(row.pin_session)) as PinSession }
          : {
              ...said,
              authorized_by: String(row.authorized_by),
              authorization_proof: String(row.proof),
            },
      );
      // Only when no newer mark of this dish replaced the row meanwhile. A newer one that is
      // refused later puts the dish back to what the server holds now, not to the old look.
      await db.batch([
        {
          sql: `UPDATE availability_pending SET was_available = ?
                WHERE item_id = ? AND changed_ms <> ?`,
          params: [answer.is_available ? 1 : 0, itemId, changedMs],
        },
        {
          // #1728: with who, since and until when, as the server holds it (null when for sale).
          sql: `UPDATE menu_item
                  SET doc = json_set(doc, '$.is_available', json(?), '$.sold_out', json(?))
                WHERE id = ? AND EXISTS (SELECT 1 FROM availability_pending
                                         WHERE item_id = ? AND changed_ms = ?)`,
          params: [
            answer.is_available ? 'true' : 'false',
            answer.is_available || answer.sold_out == null ? null : JSON.stringify(answer.sold_out),
            itemId,
            itemId,
            changedMs,
          ],
        },
        same,
      ]);
    } catch (error) {
      if (!refusal(error)) throw error;
      // Say so: the manager saw "quedó agotado" and would not know it was undone.
      const [named] = await db.query(
        `SELECT json_extract(doc, '$.name') AS name FROM menu_item WHERE id = ?`,
        [itemId],
      );
      refusals.say(
        S.pos.menu.mark.refused(String(named?.name ?? ''), (error as ApiError).messageEs),
      );
      await db.batch([
        {
          // A dish back for sale shows no mark; one that was sold out keeps the `sold_out` shown.
          sql: `UPDATE menu_item SET doc = CASE ? WHEN 1
                    THEN json_set(doc, '$.is_available', json('true'), '$.sold_out', json(NULL))
                    ELSE json_set(doc, '$.is_available', json('false')) END
                WHERE id = ? AND EXISTS (SELECT 1 FROM availability_pending
                                         WHERE item_id = ? AND changed_ms = ?)`,
          params: [Number(row.was_available) === 1 ? 1 : 0, itemId, itemId, changedMs],
        },
        same,
      ]);
      // A refused mark stands for nothing: the next mark of the dish keeps its own clock
      // (a stamp the server called too far ahead would push a correct manager's mark there too).
      // TODO: #1672 fall back to the last stamp the server accepted instead of forgetting it.
      const mine = stamped.get(db);
      if (mine?.get(itemId) === changedMs) mine.delete(itemId);
    }
    markWrites.bump();
  }
}
