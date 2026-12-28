import type { Location } from '@tamal/api-client';
import type { LocalDb } from '../db/types';

/** `id`: the location's, when the row names one as text (#1740 keeps its memory per location). */
export type DayRule = Pick<Location, 'timezone' | 'business_day_cutoff'> & { id?: string };

/**
 * #1776: the location's time zone and corte cutoff as this tablet keeps them (`local_state`
 * 'location', from the snapshot), and its id. Null when there is none yet, or when the row cannot
 * be read (not JSON, not an object, a zone or cutoff that is not text): a screen then reads as
 * with no location, never a throw. A zone the platform does not know is unreadable too.
 */
export async function readDayRule(db: LocalDb): Promise<DayRule | null> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'location'`);
  if (row === undefined) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(String(row.value));
  } catch {
    return null;
  }
  if (typeof stored !== 'object' || stored === null) return null;
  const { id, timezone, business_day_cutoff: cutoff } = stored as Record<string, unknown>;
  if (typeof timezone !== 'string' || typeof cutoff !== 'string') return null;
  try {
    // a zone the platform does not know reads as none too (security review r1)
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    return null;
  }
  return { timezone, business_day_cutoff: cutoff, ...(typeof id === 'string' ? { id } : {}) };
}
