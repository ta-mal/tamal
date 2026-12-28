import type { Shift, ShiftReceived } from '@tamal/api-client';
import { businessToday } from './orderDocs';
import type { DayRule } from './storedLocation';

/**
 * #1770 (proposed, recommended default "caja-de-ayer", waiter loop r38): which business day an
 * open drawer belongs to, against the location's business today. The day is the corte's: the
 * location's time zone and `business_day_cutoff` (contract section 1, rule 4), and both instants
 * are on the server's clock, never the tablet's own:
 * - now: the caller's `serverNowMs` (`onServerClock`, as the last pulls told it);
 * - the opening: `opened_at` put on the server's clock (`toServerClock`), or when the server
 *   received it (`Shift.received`, its own clock) if that is earlier. `opened_at` and the
 *   `business_date` the server works out from it are the tablet's clock at the opening, so a
 *   tablet hours slow would call a drawer opened a minute ago "yesterday's" (skeptic review r1).
 */

export interface ShiftDay {
  /** Business days from the opening's to the location's today; 0 today, never negative. */
  daysBehind: number;
  /** Calendar days from the opening's date to today's, in the location's time zone; >= 0. */
  calendarDays: number;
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

/** An instant that a Date can hold, else null. */
const finite = (ms: number): number | null => (Number.isFinite(new Date(ms).getTime()) ? ms : null);

/**
 * When the drawer was opened, on the server's clock: the earlier of `opened_at` put on the
 * server's clock by `toServerClock` and the first opening the server received (`received_at`,
 * its own clock). The opening cannot be later than its arrival, so a drawer opened offline last
 * night and pushed this morning is still last night's; and a tablet whose clock was slow at the
 * opening and still is gets its stamp put right.
 */
export function openedOnServerMs(
  shift: Pick<Shift, 'opened_at' | 'received'>,
  toServerClock: (tabletMs: number) => number,
  serverClockKnown = true,
): number | null {
  const stamped = finite(Date.parse(shift.opened_at));
  let earliest = stamped === null ? null : finite(toServerClock(stamped));
  // Until an answer set the server's clock, "now" is the tablet's own: the server's stamps would
  // mix two clocks (skeptic review r2), so only the tablet's stamp counts then
  // read as stored: a row of another shape is skipped, never a crash in Caja's render
  const arrivals: readonly (ShiftReceived | null)[] =
    serverClockKnown && Array.isArray(shift.received) ? shift.received : [];
  for (const one of arrivals) {
    if (one?.opening == null) continue;
    const at = finite(Date.parse(one.received_at));
    if (at !== null && (earliest === null || at < earliest)) earliest = at;
  }
  return earliest;
}

/** "11:21 a. m." in a time zone (the tablet's own when none); null when the zone is unreadable. */
function clockTime(ms: number, timeZone?: string): string | null {
  try {
    return new Date(ms).toLocaleTimeString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone === undefined ? {} : { timeZone }),
    });
  } catch {
    return null;
  }
}

/** A time Caja shows: its date ("sáb 26 dic") only when that is not today's. */
export interface CajaStamp {
  date: string | null;
  time: string;
}

/**
 * #1776: an instant this tablet stamped (a cash movement's `created_at`, the opening's), as Caja
 * reads it beside the opening line (#1770): put on the server's clock (`toServerClock`), in the
 * location's time zone, with its date when its calendar date or its business day is not today's
 * on the server's clock (`serverNowMs`). With no location (or a zone it cannot read): the time
 * alone in the tablet's zone, still on the server's clock; with a "now" past the calendar: the
 * time alone in the location's zone. Null for a stamp it cannot read.
 */
export function stampOnServer(
  iso: string,
  location: DayRule | null | undefined,
  serverNowMs: number,
  toServerClock: (tabletMs: number) => number = (ms) => ms,
): CajaStamp | null {
  const stamped = finite(Date.parse(iso));
  const ms = stamped === null ? null : finite(toServerClock(stamped));
  if (ms === null) return null;
  const alone = (): CajaStamp | null => {
    const time = clockTime(ms);
    return time === null ? null : { date: null, time };
  };
  if (location == null) return alone();
  const time = clockTime(ms, location.timezone);
  if (time === null) return alone();
  // a clock past the calendar cannot say the day: the time alone, still in the location's zone
  if (finite(serverNowMs) === null) return { date: null, time };
  const at = new Date(ms).toISOString();
  const now = new Date(serverNowMs).toISOString();
  const date = calendarDate(at, location.timezone);
  const today = calendarDate(now, location.timezone);
  const day = businessToday(location, at);
  const businessNow = businessToday(location, now);
  if (date === null || today === null || day === null || businessNow === null) {
    return { date: null, time };
  }
  return { date: date === today && day === businessNow ? null : dayLabel(date), time };
}

const daysBetween = (from: string, to: string): number => {
  const days = Math.round((dateMs(to) - dateMs(from)) / DAY_MS);
  return Number.isFinite(days) ? Math.max(0, days) : 0;
};

/**
 * The open drawer's day against today's; null without a location, one it cannot read, or a
 * clock past the calendar (a hostile `server_time`: nothing shown, never a crash).
 */
export function shiftDayOf(
  shift: Pick<Shift, 'opened_at' | 'received'>,
  location: DayRule | null | undefined,
  serverNowMs: number,
  toServerClock: (tabletMs: number) => number = (ms) => ms,
  serverClockKnown = true,
): ShiftDay | null {
  if (location == null || finite(serverNowMs) === null) return null;
  const openedMs = openedOnServerMs(shift, toServerClock, serverClockKnown);
  if (openedMs === null) return null;
  const now = new Date(serverNowMs).toISOString();
  const opened = new Date(openedMs).toISOString();
  const today = businessToday(location, now);
  const openedDay = businessToday(location, opened);
  const openedDate = calendarDate(opened, location.timezone);
  const nowDate = calendarDate(now, location.timezone);
  if (today === null || openedDay === null || openedDate === null || nowDate === null) return null;
  const time = clockTime(openedMs, location.timezone);
  if (time === null) return null;
  return {
    daysBehind: daysBetween(openedDay, today),
    calendarDays: daysBetween(openedDate, nowDate),
    date: dayLabel(openedDate),
    time,
  };
}

/**
 * The instant the location's business today began (its last cutoff), to the second, on the
 * clock the caller gives (the server's); null when its time zone or cutoff cannot be read. A
 * search over the 48 hours before, since a business day never lasts longer than 25.
 */
export function businessDayStartMs(location: DayRule, serverNowMs: number): number | null {
  // a clock estimate past the calendar (a hostile `server_time`) gives nothing, never a crash
  if (finite(serverNowMs - 2 * DAY_MS) === null || finite(serverNowMs) === null) return null;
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
