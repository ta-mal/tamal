/**
 * Instants, as the contract writes them (RFC 3339 with an offset), compared the way the server
 * compares them: by the moment they name, never by their text.
 *
 * `2026-12-01T14:00:00-06:00` and `2026-12-01T20:00:00Z` are the same instant. The device
 * writes `2026-12-01T20:00:00.123Z`; the server sends the same instant back as
 * `2026-12-01T20:00:00.123000Z` and may send microseconds a JavaScript `Date` cannot hold. So
 * an instant is read here to the microsecond, as a whole number.
 */
import { PosError } from './errors';

const RFC_3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|z|[+-]\d{2}:?\d{2})$/;

interface Parts {
  /** The date and time as written, without the fraction: `2026-12-01T14:00:00`. */
  local: string;
  /** The fraction of the second, in microseconds (what the server keeps). */
  micro: number;
  offsetMinutes: number;
  /** Microseconds since 1970-01-01T00:00:00Z. Exact as a number until the year 2255. */
  epochMicros: number;
}

const parsed = new Map<string, Parts>();
const MAX_REMEMBERED = 5000;

function parse(text: string): Parts {
  const known = parsed.get(text);
  if (known !== undefined) return known;
  const match = RFC_3339.exec(text);
  if (match === null) throw new PosError('invalid', `not an instant: ${text}`);
  const [, year, month, day, hour, minute, second = '00', fraction = '', zone = 'Z'] = match;
  const micro = Number(fraction.slice(0, 6).padEnd(6, '0'));
  let offsetMinutes = 0;
  if (zone !== 'Z' && zone !== 'z') {
    const digits = zone.slice(1).replace(':', '');
    offsetMinutes = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4));
    if (zone.startsWith('-')) offsetMinutes = -offsetMinutes;
  }
  const utcMs = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  if (Number.isNaN(utcMs)) throw new PosError('invalid', `not an instant: ${text}`);
  const parts: Parts = {
    local: `${year}-${month}-${day}T${hour}:${minute}:${second}`,
    micro,
    offsetMinutes,
    epochMicros: (utcMs - offsetMinutes * 60_000) * 1000 + micro,
  };
  // The same few hundred instants are compared again and again while an order is on screen.
  if (parsed.size >= MAX_REMEMBERED) parsed.clear();
  parsed.set(text, parts);
  return parts;
}

/** Microseconds since the Unix epoch. Two texts of the same instant give the same number. */
export function epochMicros(instant: string): number {
  return parse(instant).epochMicros;
}

/** Milliseconds since the Unix epoch, for a column the database sorts by. */
export function epochMillis(instant: string): number {
  return Math.floor(parse(instant).epochMicros / 1000);
}

/** Negative when `a` is earlier, positive when later, 0 when they are the same instant. */
export function compareInstants(a: string, b: string): number {
  return epochMicros(a) - epochMicros(b);
}

/**
 * The instant as the server's models write it: microseconds only when there are some (then
 * always six digits), `Z` for an offset of zero, any other offset as it came. Two versions of
 * a fact that tie are settled by their text, so the text must be the server's.
 */
export function wireInstant(instant: string): string {
  const { local, micro, offsetMinutes } = parse(instant);
  const fraction = micro === 0 ? '' : `.${String(micro).padStart(6, '0')}`;
  if (offsetMinutes === 0) return `${local}${fraction}Z`;
  const minutes = Math.abs(offsetMinutes);
  const hh = String(Math.trunc(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${local}${fraction}${offsetMinutes < 0 ? '-' : '+'}${hh}:${mm}`;
}

/**
 * An instant from microseconds since the epoch: what the device writes. In UTC, and in the
 * server's own text (`wireInstant`), so a document comes back from a push exactly as it left
 * and the device does not see a change where there is none.
 */
export function instantFromMicros(micros: number): string {
  if (!Number.isFinite(micros)) throw new PosError('invalid', 'the clock gave no time');
  const seconds = Math.floor(micros / 1_000_000);
  const micro = micros - seconds * 1_000_000;
  const text = new Date(seconds * 1000).toISOString().slice(0, 19); // 2026-12-01T20:00:00
  return micro === 0 ? `${text}Z` : `${text}.${String(micro).padStart(6, '0')}Z`;
}

/** The device's clock as an instant of the contract. */
export function instantOf(now: Date | number): string {
  return instantFromMicros((typeof now === 'number' ? now : now.getTime()) * 1000);
}

/**
 * The clock of a fact that changes now (contract section 5.3, rule 3): the device's time, or
 * one millisecond after the clock the fact already had when the device's time is not after
 * it. A change made here is then never older than the value it replaces.
 */
export function nextClock(existing: string | null | undefined, now: string): string {
  if (existing == null) return now;
  const had = epochMicros(existing);
  return epochMicros(now) > had ? now : instantFromMicros(had + 1000);
}

/** The later of two instants; the first one when they are the same. */
export function laterOf(a: string, b: string): string {
  return compareInstants(b, a) > 0 ? b : a;
}
