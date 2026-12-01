import { businessDate, instantOf } from '@tamal/pos-documents';
import { type Core, tags } from './core';
import { readState } from './queries';

/**
 * Keeps the device from holding every sale it ever saw. A pull brings closed orders too, and
 * nothing else would ever remove them: a tablet would carry a year of orders it never opens.
 *
 * What goes: orders that are closed or cancelled, closed shifts and their cash movements,
 * with a business date older than `keepDays` days before today's. What never goes: anything
 * open, and anything with a change still waiting in the outbox. The server has all of it; the
 * device only forgets its own copy.
 */
export interface PruneReport {
  /** Orders, shifts and cash movements older than this business date were removed. */
  before: string | null;
  orders: number;
}

/** Two weeks: enough to reprint or reopen last weekend's ticket with no network. */
export const KEEP_DAYS = 14;

/** `days` before a plain date (`YYYY-MM-DD`). */
function daysBefore(date: string, days: number): string {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

export function prune(core: Core, keepDays = KEEP_DAYS): Promise<PruneReport> {
  return core.write(async (tx) => {
    const location = await readState(tx, 'location');
    if (location === null) return { before: null, orders: 0 };
    const today = businessDate(
      instantOf(tx.nowMs),
      location.timezone,
      location.business_day_cutoff,
    );
    const before = daysBefore(today, keepDays);
    const old = await tx.query(
      `SELECT COUNT(*) AS found FROM pos_order
        WHERE status <> 'open' AND business_date < ?
          AND id NOT IN (SELECT id FROM outbox WHERE entity = 'order')`,
      [before],
    );
    const orders = Number(old[0]?.found ?? 0);
    const oldShifts = await tx.query(
      `SELECT COUNT(*) AS found FROM pos_shift WHERE status <> 'open' AND business_date < ?`,
      [before],
    );
    if (orders === 0 && Number(oldShifts[0]?.found ?? 0) === 0) return { before, orders: 0 };

    tx.add(
      // A shift that is still open and loses payments here is no longer whole on the device.
      {
        sql: `UPDATE pos_shift SET seen_whole = 0 WHERE status = 'open' AND id IN
                (SELECT p.shift_id FROM pos_payment p JOIN pos_order o ON o.id = p.order_id
                  WHERE o.status <> 'open' AND o.business_date < ?
                    AND o.id NOT IN (SELECT id FROM outbox WHERE entity = 'order'))`,
        params: [before],
      },
      {
        sql: `DELETE FROM pos_payment WHERE order_id IN
                (SELECT id FROM pos_order WHERE status <> 'open' AND business_date < ?
                    AND id NOT IN (SELECT id FROM outbox WHERE entity = 'order'))`,
        params: [before],
      },
      {
        sql: `DELETE FROM pos_order WHERE status <> 'open' AND business_date < ?
                AND id NOT IN (SELECT id FROM outbox WHERE entity = 'order')`,
        params: [before],
      },
      {
        sql: `DELETE FROM pos_cash_movement WHERE shift_id IN
                (SELECT id FROM pos_shift WHERE status <> 'open' AND business_date < ?
                    AND id NOT IN (SELECT id FROM outbox WHERE entity = 'shift'))
                AND id NOT IN (SELECT id FROM outbox WHERE entity = 'cash_movement')`,
        params: [before],
      },
      {
        sql: `DELETE FROM pos_shift WHERE status <> 'open' AND business_date < ?
                AND id NOT IN (SELECT id FROM outbox WHERE entity = 'shift')
                AND id NOT IN (SELECT shift_id FROM pos_cash_movement)`,
        params: [before],
      },
    );
    tx.touch(tags.everything);
    return { before, orders };
  });
}
