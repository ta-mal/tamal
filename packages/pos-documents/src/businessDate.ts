/**
 * The business date of an instant: a plain date in the location's time zone, where a sale
 * before the cutoff belongs to the day before (contract section 1, rule 4). A taco sold at
 * 01:30 with a cutoff of 05:00 is yesterday's sale.
 *
 * The same rule as `tamal_pos_core.context.business_date`, which the server applies again on
 * the first push; when the two disagree it stores its own and flags the document
 * `business_date_adjusted`. The time zone data is the platform's own (`Intl`).
 */
import { PosError } from './errors';
import { epochMicros } from './instant';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      throw new PosError('invalid', `unknown time zone ${JSON.stringify(timeZone)}`);
    }
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

const CUTOFF = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;

/** A time of day (`"05:00:00"`) as microseconds after midnight. */
function microsOfDay(time: string): number {
  const match = CUTOFF.exec(time);
  if (match === null) throw new PosError('invalid', `not a time of day: ${time}`);
  const [, hours, minutes, seconds = '0', fraction = ''] = match;
  const whole = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return whole * 1_000_000 + Number(fraction.slice(0, 6).padEnd(6, '0'));
}

/**
 * @param instant when it happened (RFC 3339)
 * @param timeZone the location's IANA time zone (`Location.timezone`)
 * @param cutoff the location's cutoff as a time of day (`Location.business_day_cutoff`)
 * @returns the date as `YYYY-MM-DD`
 */
export function businessDate(instant: string, timeZone: string, cutoff: string): string {
  const micros = epochMicros(instant);
  const ms = Math.floor(micros / 1000);
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatterOf(timeZone).formatToParts(new Date(ms))) {
    parts[part.type] = Number(part.value);
  }
  const { year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0 } = parts;
  const sinceMidnight = (hour * 3600 + minute * 60 + second) * 1_000_000 + (micros % 1_000_000);
  // Date.UTC rolls a day of 0 back into the month before, and January into December.
  const date = new Date(
    Date.UTC(year, month - 1, sinceMidnight < microsOfDay(cutoff) ? day - 1 : day),
  );
  return date.toISOString().slice(0, 10);
}
