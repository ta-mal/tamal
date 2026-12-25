import type { SqlStatement } from '../db/types';

/**
 * #720, #734: a pull or a snapshot passes over the server's copy of a document this device
 * changed and has not pushed (an order in `order_pending`, a cash shift in `shift_pending`), and
 * its cursor moves on, so no later pull brings that copy. The waiting row is marked (`skipped`:
 * `'pull'` or `'snapshot'`, and `skipped_in_flight` when a push carrying it was out then: its
 * answer may be a replay of one given before that copy, #726), and a pull keeps the cursor held
 * before the first such page (`local_state` `refetch_from`, set once). When the server confirms
 * the push and wrote nothing newer, the cursor goes back there, or a new snapshot is asked for
 * (`snapshot_due`), so the copy comes the usual way, as it is then (contract 5.5). The device
 * never merges copies itself. Cash movements get no mark (#748): this device only ever adds
 * one, and the only thing the server can add to its copy is `flags`, set once when it arrives
 * (a manager reviews them on the server; cf. orders' `flags`, #143). The tablet reads them of a
 * write-off only (#1502, `writeOffStands`), and takes them from the push's answer
 * (`cashOutbox.ts`: an answer `unchanged` to a retry carries them too), so a pull that passes
 * over a waiting movement still loses nothing the tablet uses.
 */
export interface Waiting {
  /** Where this device's unconfirmed documents of one kind wait. */
  readonly table: 'order_pending' | 'shift_pending';
  /** The document's id in that table. */
  readonly key: 'order_id' | 'shift_id';
  /** SQL: the push on its way carries this row's document. */
  readonly inFlight: string;
}

export const WAITING_ORDERS: Waiting = {
  table: 'order_pending',
  key: 'order_id',
  inFlight: `EXISTS (
    SELECT 1 FROM push_batch, json_each(push_batch.sent) AS sent
    WHERE json_extract(sent.value, '$.id') = order_pending.order_id)`,
};

export const WAITING_SHIFTS: Waiting = {
  table: 'shift_pending',
  key: 'shift_id',
  inFlight: `EXISTS (
    SELECT 1 FROM cash_batch, json_each(cash_batch.sent, '$.shifts') AS sent
    WHERE json_extract(sent.value, '$.id') = shift_pending.shift_id)`,
};

const ALL: readonly Waiting[] = [WAITING_ORDERS, WAITING_SHIFTS];

/**
 * A pull brings this document and passes over it because the device changed it. Runs before the
 * page moves the cursor. A refused document may wait for a long time: it never holds
 * `refetch_from` (`unpin`), so it is marked `'snapshot'` at once. One marked by a snapshot
 * keeps that mark.
 */
export function passedOverByPull(w: Waiting, docId: string): SqlStatement[] {
  return [
    {
      sql: `INSERT OR IGNORE INTO local_state (key, value)
            SELECT 'refetch_from', value FROM local_state
            WHERE key = 'cursor' AND EXISTS (
              SELECT 1 FROM ${w.table}
              WHERE ${w.key} = ? AND skipped IS NOT 'snapshot' AND refused IS NULL)`,
      params: [docId],
    },
    {
      sql: `UPDATE ${w.table}
            SET skipped = COALESCE(
                  skipped, CASE WHEN refused IS NULL THEN 'pull' ELSE 'snapshot' END),
                skipped_in_flight = skipped_in_flight OR ${w.inFlight}
            WHERE ${w.key} = ?`,
      params: [docId],
    },
  ];
}

/**
 * A new snapshot passes over every waiting document (or leaves it out), and keeps no cursor
 * before it: when its push is confirmed with nothing newer written, only another snapshot
 * brings the server's copy.
 */
export const passedOverBySnapshot = (w: Waiting): SqlStatement => ({
  sql: `UPDATE ${w.table} SET skipped = 'snapshot',
          skipped_in_flight = skipped_in_flight OR ${w.inFlight}`,
});

/**
 * A document the server refused, refused for this device, or left unanswered may wait for a
 * long time: it stops holding `refetch_from`, so others never go back that far for it. Its own
 * copy then needs a snapshot, if a later push of it writes nothing newer. `rev`: only that
 * revision (a refusal of an older one is moot).
 */
export const unpin = (w: Waiting, docId: string, rev?: number): SqlStatement => ({
  sql: `UPDATE ${w.table} SET skipped = 'snapshot'
        WHERE ${w.key} = ? AND skipped = 'pull' AND (? IS NULL OR rev = ?)`,
  params: [docId, rev ?? null, rev ?? null],
});

/**
 * The server confirmed revision `rev` with `outcome`; runs before its waiting row goes. If a
 * page passed over the server's copy and the server wrote nothing newer than it (`unchanged`,
 * or any answer to a push that was out when the copy was skipped), the cursor goes back to
 * `refetch_from`, or a snapshot is asked for. Otherwise the server wrote this push after the
 * skip, and the next pull brings it.
 */
export function askAgain(w: Waiting, docId: string, rev: number, outcome: string): SqlStatement[] {
  const waited = `EXISTS (
    SELECT 1 FROM ${w.table} WHERE ${w.key} = ? AND rev = ? AND skipped = ?
      AND (? = 'unchanged' OR skipped_in_flight = 1))`;
  return [
    {
      sql: `UPDATE local_state
            SET value = (SELECT value FROM local_state WHERE key = 'refetch_from')
            WHERE key = 'cursor'
              AND EXISTS (SELECT 1 FROM local_state WHERE key = 'refetch_from')
              AND ${waited}`,
      params: [docId, rev, 'pull', outcome],
    },
    {
      sql: `INSERT OR REPLACE INTO local_state (key, value)
            SELECT 'snapshot_due', '1' WHERE ${waited}`,
      params: [docId, rev, 'snapshot', outcome],
    },
  ];
}

/**
 * The earliest skipped page is kept while any document a pull skipped still waits, order or
 * shift: every other one was skipped on that page or later, so going back there brings each.
 */
export const dropRefetchFrom = (): SqlStatement => ({
  sql: `DELETE FROM local_state WHERE key = 'refetch_from' AND NOT EXISTS (
          ${ALL.map((w) => `SELECT 1 FROM ${w.table} WHERE skipped = 'pull'`).join(' UNION ALL ')})`,
});
