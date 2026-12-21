import { isApiError, type ItemAvailability, type ItemAvailabilityRequest } from '@tamal/api-client';
import type { LocalDb, SqlStatement } from '../db/types';
import { type PinKeys, proveAuthorization } from '../pin/pinCrypto';
import { notifyWrite } from './writes';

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

const SET_DOC = (value: string) =>
  `UPDATE menu_item SET doc = json_set(doc, '$.is_available', json(${value})) WHERE id = ?`;

/** The dish's document says what a mark says: used for the mark itself and for the server's answer. */
function showAs(itemId: string, available: boolean): SqlStatement {
  return { sql: SET_DOC(available ? "'true'" : "'false'"), params: [itemId] };
}

/**
 * Re-applies every mark that still waits on top of the menu documents a snapshot or a pull has
 * just written, so a server copy older than the mark never undoes it on the screen.
 */
export const keepMarks = (): SqlStatement => ({
  sql: `UPDATE menu_item SET doc = json_set(doc, '$.is_available', json(CASE
          (SELECT p.is_available FROM availability_pending p WHERE p.item_id = menu_item.id)
          WHEN 1 THEN 'true' ELSE 'false' END))
        WHERE id IN (SELECT item_id FROM availability_pending)`,
});

/** The marks leave with the location. */
export const clearMarks = (): SqlStatement => ({ sql: `DELETE FROM availability_pending` });

export interface MarkInput {
  itemId: string;
  /** False: sold out. True: back. */
  isAvailable: boolean;
  /** This tablet: the proof is made for the device that asks (contract 5.7). */
  deviceId: string;
  /** The manager who typed their PIN; `keys` makes the one proof and is zeroed whatever happens. */
  authorizer: { staffId: string; keys: PinKeys };
  /** The device's clock when the PIN was typed: the fact's own clock. */
  nowMs: number;
}

/** What the dish is as this device shows it; null when it is not on the menu. */
async function shown(db: LocalDb, itemId: string): Promise<boolean | null> {
  const [row] = await db.query(
    `SELECT json_extract(doc, '$.is_available') AS available FROM menu_item WHERE id = ?`,
    [itemId],
  );
  if (row === undefined) return null;
  return row.available !== 0; // absent: a dish is available unless it says otherwise
}

/**
 * Marks the dish on this device and keeps the mark for the server. Saved in one transaction with
 * the dish's new look, so a tablet killed in between has both or neither.
 */
export async function markAvailability(db: LocalDb, input: MarkInput): Promise<void> {
  const { staffId, keys } = input.authorizer;
  let proof: string;
  try {
    proof = await proveAuthorization(
      keys,
      staffId,
      input.deviceId,
      input.isAvailable ? 'item_available' : 'item_sold_out',
      input.itemId,
      input.nowMs,
    );
  } finally {
    keys.proofKey.fill(0);
  }
  const was = await shown(db, input.itemId);
  if (was === null) throw new Error('This dish is not on the menu this tablet holds.');
  await db.batch([
    {
      // `was_available` stays what it was before the first unanswered mark of this dish.
      sql: `INSERT OR REPLACE INTO availability_pending
              (item_id, is_available, changed_ms, authorized_by, proof, was_available, queued_at)
            VALUES (?, ?, ?, ?, ?,
                    COALESCE((SELECT was_available FROM availability_pending WHERE item_id = ?), ?),
                    ?)`,
      params: [
        input.itemId,
        input.isAvailable ? 1 : 0,
        Math.floor(input.nowMs),
        staffId,
        proof,
        input.itemId,
        was ? 1 : 0,
        input.nowMs,
      ],
    },
    showAs(input.itemId, input.isAvailable),
  ]);
  notifyWrite();
}

export async function marksWaiting(db: LocalDb): Promise<number> {
  const [row] = await db.query(`SELECT COUNT(*) AS n FROM availability_pending`);
  return Number(row?.n ?? 0);
}

/** An answer of the server that says this mark will never be taken: it is dropped. */
function refusal(error: unknown): boolean {
  return (
    isApiError(error) && (error.status === 403 || error.status === 404 || error.status === 422)
  );
}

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
    `SELECT item_id, is_available, changed_ms, authorized_by, proof, was_available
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
      const answer = await put(itemId, {
        is_available: Number(row.is_available) === 1,
        changed_at: new Date(changedMs).toISOString(),
        authorized_by: String(row.authorized_by),
        authorization_proof: String(row.proof),
      });
      // Only when no newer mark of this dish replaced the row meanwhile.
      await db.batch([
        {
          sql: `UPDATE menu_item SET doc = json_set(doc, '$.is_available', json(?))
                WHERE id = ? AND EXISTS (SELECT 1 FROM availability_pending
                                         WHERE item_id = ? AND changed_ms = ?)`,
          params: [answer.is_available ? 'true' : 'false', itemId, itemId, changedMs],
        },
        same,
      ]);
    } catch (error) {
      if (!refusal(error)) throw error;
      await db.batch([
        {
          sql: `UPDATE menu_item SET doc = json_set(doc, '$.is_available', json(?))
                WHERE id = ? AND EXISTS (SELECT 1 FROM availability_pending
                                         WHERE item_id = ? AND changed_ms = ?)`,
          params: [Number(row.was_available) === 1 ? 'true' : 'false', itemId, itemId, changedMs],
        },
        same,
      ]);
    }
    notifyWrite();
  }
}
