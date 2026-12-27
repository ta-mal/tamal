import type { Location } from '@tamal/api-client';
import type { LocalDb } from '../db/types';

export type DayRule = Pick<Location, 'timezone' | 'business_day_cutoff'>;

/**
 * #1776: the location's time zone and corte cutoff as this tablet keeps them (`local_state`
 * 'location', from the snapshot). Null when there is none yet, or when the row cannot be read (not
 * JSON, not an object, a zone or cutoff that is not text): a screen then reads as with no
 * location, never a throw.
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
  const { timezone, business_day_cutoff: cutoff } = stored as Record<string, unknown>;
  return typeof timezone === 'string' && typeof cutoff === 'string'
    ? { timezone, business_day_cutoff: cutoff }
    : null;
}
