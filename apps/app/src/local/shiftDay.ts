import type { Location, Shift } from '@tamal/api-client';
import { businessToday } from './orderDocs';

/**
 * #1770 (proposed, recommended default "caja-de-ayer", waiter loop r38): which business day an
 * open drawer belongs to, against the location's business today. The day is the corte's: the
 * location's time zone and `business_day_cutoff` (contract section 1, rule 4), read on the
 * server's clock (`onServerClock`, the caller's `serverNowMs`), never the tablet's own. The
 * shift's `business_date` is the one the server set from its `opened_at` on the first push.
 */

type DayRule = Pick<Location, 'timezone' | 'business_day_cutoff'>;

export interface ShiftDay {
  /** Business days from the shift's to the location's today; 0 today, never negative. */
  daysBehind: number;
  /** `opened_at` falls on another calendar date than now, both in the location's time zone. */
  otherDate: boolean;
  /** The calendar date it was opened, in the location's time zone: "sáb 26 dic". */
  date: string;
  /** The time it was opened, in the location's time zone: "11:21 a. m.". */
  time: string;
}

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] as const;
const MONTHS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const;
const DAY_MS = 86_400_000;

/** A plain date `YYYY-MM-DD` as a UTC instant at its midnight; NaN when it is not one. */
const dateMs = (date: string): number => Date.parse(`${date.slice(0, 10)}T00:00:00Z`);

/** "sáb 26 dic" for a plain date `YYYY-MM-DD`. */
function dayLabel(date: string): string {
  const day = new Date(dateMs(date));
  return `${WEEKDAYS[day.getUTCDay()] ?? ''} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()] ?? ''}`;
}

/** The calendar date of an instant in a time zone (a cutoff of midnight). */
const calendarDate = (instant: string, timezone: string): string | null =>
  businessToday({ timezone, business_day_cutoff: '00:00' }, instant);

/** The open drawer's day against today's; null without a location or one it cannot read. */
export function shiftDayOf(
  shift: Pick<Shift, 'opened_at' | 'business_date'>,
  location: DayRule | null | undefined,
  serverNowMs: number,
): ShiftDay | null {
  if (location == null) return null;
  const now = new Date(serverNowMs).toISOString();
  const today = businessToday(location, now);
  const opened = calendarDate(shift.opened_at, location.timezone);
  const nowDate = calendarDate(now, location.timezone);
  if (today === null || opened === null || nowDate === null) return null;
  const behind = Math.round((dateMs(today) - dateMs(shift.business_date)) / DAY_MS);
  let time: string;
  try {
    time = new Date(shift.opened_at).toLocaleTimeString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: location.timezone,
    });
  } catch {
    return null;
  }
  return {
    daysBehind: Number.isFinite(behind) ? Math.max(0, behind) : 0,
    otherDate: opened !== nowDate,
    date: dayLabel(opened),
    time,
  };
}

/**
 * The instant the location's business today began (its last cutoff), to the second, on the
 * clock the caller gives (the server's); null when its time zone or cutoff cannot be read. A
 * search over the 48 hours before, since a business day never lasts longer than 25.
 */
export function businessDayStartMs(location: DayRule, serverNowMs: number): number | null {
  const dayAt = (ms: number) => businessToday(location, new Date(ms).toISOString());
  const today = dayAt(serverNowMs);
  if (today === null) return null;
  let before = serverNowMs - 2 * DAY_MS; // an earlier business day
  let within = serverNowMs; // today's
  while (within - before > 1000) {
    const mid = before + Math.floor((within - before) / 2);
    if (dayAt(mid) === today) within = mid;
    else before = mid;
  }
  // a cutoff is a whole minute, and `before` < cutoff <= `within` < `before` + 1 s
  return Math.floor(within / 1000) * 1000;
}
