import type { Order, OrderEvent } from '@tamal/api-client';
import { stableIdSync } from './stableIdSync';

/**
 * #1440, #1445: what a fold's `merged_in` event says of each copy it added (`data.copy_of`, a
 * list of `{copy, dish, line, at}`): the dish's origin (its first line), the version (a line) the
 * copy carries and, since #1445 (proposed, recommended default), the instant that version was
 * born (its own `created_at`, or its own `at` when it was itself a copy), so of two unsent
 * changes of a dish the one made last counts wherever folds took them, not the one folded last.
 */

/** A dish's origin (its first line), the version a copy carries, and when that version was born. */
export interface CopyOf {
  dish: string;
  line: string;
  /** Unset in an event written before #1445: the copy's own `created_at` stands in. */
  at?: string;
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * An instant in whole microseconds since 1970, as the server compares them: `Date.parse` keeps
 * the millisecond, the three digits after it are added (the server cuts a time at the
 * microsecond). Exact integers up to about the year 2255. NaN when the text is no time.
 */
export function instantUs(iso: string): number {
  const read = Date.parse(iso);
  if (Number.isNaN(read)) return read;
  const finer = /^[^.]*\.\d{3}(\d{1,3})/.exec(iso)?.[1] ?? '';
  return read * 1000 + Number(finer.padEnd(3, '0'));
}

// #1565 item 4: one strict RFC 3339 form, as the server reads a birth (`copy_of.py` `_instant`).
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/;
const EARLIEST_US = 0; // 1970-01-01T00:00:00Z (`tamal_contracts.sync.EARLIEST_INSTANT`)
const LAST_US = Date.UTC(2199, 11, 31, 23, 59, 59) * 1000; // `LAST_INSTANT`
const daysIn = (year: number, month: number): number =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;

/**
 * #1565 item 4 (proposed, recommended default): a birth in microseconds, read as the server reads
 * one: upper-case `T` and `Z`, whole seconds and at most six digits of fraction, an offset as `Z`
 * or `+hh:mm`, a real date and time (`Date.parse` takes February 30 and 24:00), from 1970 to the
 * calendar's last instant. Undefined for anything else: no birth.
 */
export function birthUs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const form = RFC3339.exec(value);
  if (form === null) return undefined;
  const part = (i: number): number => Number(form[i] ?? 0);
  const [year, month, day] = [part(1), part(2), part(3)];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysIn(year, month) ||
    part(4) > 23 ||
    part(5) > 59 ||
    part(6) > 59 ||
    part(7) > 23 ||
    part(8) > 59
  ) {
    return undefined;
  }
  const us = instantUs(value);
  return us >= EARLIEST_US && us <= LAST_US ? us : undefined;
}

/** The server's clock tolerance (`DEFAULT_CLOCK_SKEW_TOLERANCE`, 5 minutes). */
export const CLOCK_SKEW_MS = 5 * 60_000;
/** The same tolerance in microseconds, to compare instants as the server does. */
export const CLOCK_SKEW_US = CLOCK_SKEW_MS * 1000;

/**
 * Every copy's dish and version the `merged_in` events carry, by copy id. A version is born
 * before a fold copies it, so a birth later than its own event by more than the clock tolerance
 * is none; up to it, the birth is a faster tablet's clock (as `copy_of.py` reads it, to the
 * microsecond).
 */
export function copiesIn(events: readonly OrderEvent[]): Map<string, CopyOf> {
  const found = new Map<string, CopyOf>();
  for (const event of events) {
    const list: unknown = event.kind === 'merged_in' ? event.data?.copy_of : undefined;
    if (!Array.isArray(list)) continue;
    const foldUs = instantUs(event.at);
    for (const value of list as unknown[]) {
      if (!isRecord(value)) continue;
      const { copy, dish, line } = value;
      if (!isId(copy) || !isId(dish) || !isId(line)) continue;
      const born = birthUs(value.at);
      const at =
        born !== undefined && born <= foldUs + CLOCK_SKEW_US ? (value.at as string) : undefined;
      // An entry with the birth beats one without it (an older tablet's event of the same copy).
      const known = found.get(copy);
      if (known !== undefined && (known.at !== undefined || at === undefined)) continue;
      found.set(copy, at !== undefined ? { dish, line, at } : { dish, line });
    }
  }
  return found;
}

/** Every copy's dish and version the bill's `merged_in` events carry, by copy id. */
export const copiesOf = (bill: Order): Map<string, CopyOf> => copiesIn(bill.events ?? []);

const CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `value` is an id in its canonical form, any case (server `copy_of.canonical_id`). */
export const isCanonicalId = (value: unknown): value is string =>
  typeof value === 'string' && CANONICAL.test(value);

/**
 * `copiesIn` over the `copy_of` entries whose copy, dish and line are canonical ids, read in
 * lower case: any other entry is dropped before the entries of one copy are weighed (server
 * `copy_of.canonical_copies`, #1565 review round 1).
 */
export function canonicalCopiesIn(events: readonly OrderEvent[]): Map<string, CopyOf> {
  const valid = events.map((e) => {
    const list: unknown = e.data?.copy_of;
    if (!Array.isArray(list)) return e;
    const kept = (list as unknown[]).flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const { copy, dish, line } = entry;
      if (!isCanonicalId(copy) || !isCanonicalId(dish) || !isCanonicalId(line)) return [];
      return [
        { ...entry, copy: copy.toLowerCase(), dish: dish.toLowerCase(), line: line.toLowerCase() },
      ];
    });
    return { ...e, data: { ...e.data, copy_of: kept } };
  });
  return copiesIn(valid);
}

/** When each copy's version was born (microseconds), by copy id. */
export type Births = ReadonlyMap<string, number>;

/**
 * When each copy's version was born (microseconds), by copy id in lower case, for the copies of
 * bill `order` whose id is their version's on it (server `copy_of.births`); copies of an older
 * event are missing, and so are entries whose ids are not canonical (`canonicalCopiesIn`).
 */
export function birthsOf(events: readonly OrderEvent[], order: string): Map<string, number> {
  const births = new Map<string, number>();
  const bill = order.toLowerCase();
  for (const [copy, { line, at }] of canonicalCopiesIn(events)) {
    const born = at === undefined ? undefined : birthUs(at);
    if (born === undefined) continue;
    if (copy === stableIdSync('line', line, bill)) births.set(copy, born);
  }
  return births;
}
