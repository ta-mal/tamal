import type { Order, OrderEvent } from '@tamal/api-client';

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
// An instant with its offset, as the server reads one (`copy_of.py` `_instant`): no offset, or a
// date alone, is no birth.
const WITH_OFFSET = /T.*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && WITH_OFFSET.test(value) && !Number.isNaN(Date.parse(value));

/** The server's clock tolerance (`DEFAULT_CLOCK_SKEW_TOLERANCE`, 5 minutes). */
export const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Every copy's dish and version the `merged_in` events carry, by copy id. A version is born
 * before a fold copies it, so a birth later than its own event by more than the clock tolerance
 * is none; up to it, the birth is a faster tablet's clock (as `copy_of.py` reads it).
 */
export function copiesIn(events: readonly OrderEvent[]): Map<string, CopyOf> {
  const found = new Map<string, CopyOf>();
  for (const event of events) {
    const list: unknown = event.kind === 'merged_in' ? event.data?.copy_of : undefined;
    if (!Array.isArray(list)) continue;
    for (const value of list as unknown[]) {
      if (!isRecord(value)) continue;
      const { copy, dish, line } = value;
      if (!isId(copy) || !isId(dish) || !isId(line)) continue;
      const born =
        isInstant(value.at) && Date.parse(value.at) <= Date.parse(event.at) + CLOCK_SKEW_MS;
      const at = born ? (value.at as string) : undefined;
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

export type Births = ReadonlyMap<string, number>;

/** When each copy's version was born (ms), by copy id; copies of an older event are missing. */
export function birthsOf(events: readonly OrderEvent[]): Map<string, number> {
  const births = new Map<string, number>();
  for (const [copy, { at }] of copiesIn(events)) {
    if (at !== undefined) births.set(copy, Date.parse(at));
  }
  return births;
}
