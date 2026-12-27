import { businessDate } from './orderDocs';

/**
 * #1728 (proposed, recommended default "agotado-por-hoy", waiter loop r32): a dish marked agotado
 * "Por hoy" is for sale again by itself at the start of the location's next business day (its
 * `business_day_cutoff` in its time zone, the boundary the corte uses), never at the tablet's
 * midnight. The server decides it and writes it on the mark (`sold_out.ends_at`); this tablet
 * reads it on its estimate of the server's clock (`onServerClock`). The tablet's twin of
 * `tamal_pos_core.availability` (`sold_out_ends_at`, `shown_available`), held to the shared
 * vectors `packages/pos-core/tests/vectors/sold_out_day.json`: used only for a mark made here
 * before the server answers.
 */

/** The offset of `timeZone` from UTC at the instant `ms`, in milliseconds. */
function offsetMs(ms: number, timeZone: string): number {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  for (const part of format.formatToParts(new Date(ms))) parts[part.type] = Number(part.value);
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts;
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  return wall - (ms - (((ms % 1000) + 1000) % 1000));
}

/**
 * The instant a wall time `date` + `hh:mm` reads in `timeZone`. A wall time the clocks skip
 * (spring forward) or show twice (fall back) takes the offset in effect before the change, as
 * Python's fold=0 and the server's `app.sold_out_ends_at` do.
 */
function wallToInstant(date: string, hhmm: string, timeZone: string): number {
  const [y = 0, mo = 1, d = 1] = date.split('-').map(Number);
  const [h = 0, mi = 0] = hhmm.split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const before = offsetMs(wall - 86_400_000, timeZone); // a day earlier: before any change
  const guess = wall - before;
  const after = offsetMs(guess, timeZone);
  if (after === before) return guess;
  const other = wall - after;
  if (offsetMs(other, timeZone) === after) return other;
  return guess; // a skipped wall time
}

/** When a mark "Por hoy" stamped at `changedAt` (ISO 8601) ends by itself, as ISO 8601 in UTC. */
export function soldOutEndsAt(changedAt: string, timeZone: string, cutoff: string): string {
  const today = businessDate(changedAt, timeZone, cutoff);
  const [y = 0, mo = 1, d = 1] = today.split('-').map(Number);
  const next = new Date(Date.UTC(y, mo - 1, d + 1)).toISOString().slice(0, 10);
  return new Date(wallToInstant(next, cutoff.slice(0, 5), timeZone)).toISOString();
}

/** Whether a dish is for sale at `serverNowMs` when its mark says `available` and ends at `endsAt`. */
export function shownAvailable(
  available: boolean,
  endsAt: string | null | undefined,
  serverNowMs: number,
): boolean {
  if (available) return true;
  if (endsAt == null) return false;
  const ends = Date.parse(endsAt);
  return !Number.isNaN(ends) && serverNowMs >= ends;
}
