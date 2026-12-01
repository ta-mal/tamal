import type { KeyValueStore } from '../platform';

/**
 * Slows down someone guessing a PIN, person by person.
 *
 * The first four wrong PINs for a person cost nothing. The fifth locks that person's name for
 * a minute, and every wrong PIN after it locks again for longer, up to fifteen minutes. Only a
 * right PIN, or a new PIN set by a manager, starts the count again: waiting does not.
 *
 * | Wrong PINs in a row | Wait before the next try |
 * |---|---|
 * | 1 to 4 | none |
 * | 5 | 1 minute |
 * | 6 | 2 minutes |
 * | 7 | 5 minutes |
 * | 8 | 10 minutes |
 * | 9 or more | 15 minutes |
 *
 * How it resists the obvious tricks:
 *
 * - **Closing the app.** An attempt is counted and saved BEFORE the PIN is checked, and a
 *   right PIN takes it back. Killing the app while it checks leaves the attempt counted.
 * - **Changing the tablet's clock.** A wait is not "until 10:42": it is a number of
 *   milliseconds left, counted down by a clock that only moves forward while the app runs
 *   (`performance.now`), and saved every few seconds. Moving the wall clock does nothing, in
 *   either direction. The price: time with the app closed, or the tablet asleep, does not
 *   count towards a wait.
 * - **Trying someone else meanwhile.** Counters are per person, so one person's mistakes
 *   never lock the others out, and nobody can lock the whole tablet on a Friday night.
 *
 * What it does not resist: someone who can edit or delete the app's files. They can also copy
 * the PIN verifiers and need no guesses at all (docs/tamal/08-pairing-and-login.md).
 */

/** The wrong PIN that starts the waits. Before it, the person is told how many are left. */
export const LOCK_AFTER_FAILURES = 5;

const MINUTE = 60_000;
const WAITS_MS = [1 * MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE] as const;
export const LONGEST_WAIT_MS = 15 * MINUTE;

/** How long a person waits after their `failures`-th wrong PIN in a row. */
export function waitAfter(failures: number): number {
  if (failures < LOCK_AFTER_FAILURES) return 0;
  return WAITS_MS[Math.min(failures - LOCK_AFTER_FAILURES, WAITS_MS.length - 1)] ?? LONGEST_WAIT_MS;
}

export interface PinThrottle {
  /** Milliseconds this person must still wait. 0: they may try now. */
  waitMs: (staffId: string, tag: string) => number;
  /** Wrong PINs in a row for this person's current PIN. */
  failures: (staffId: string, tag: string) => number;
  /**
   * Counts an attempt, and saves it, before the PIN is checked. False: the person is
   * waiting, and nothing was counted.
   */
  begin: (staffId: string, tag: string) => boolean;
  /** The PIN was right: forgets the count. Answers how many wrong ones came before it. */
  succeed: (staffId: string) => number;
  /** Saves how much of each wait is left. Called every few seconds and when the app hides. */
  checkpoint: () => void;
  /** Forgets people who are not staff any more. */
  keepOnly: (staffIds: readonly string[]) => void;
}

interface Entry {
  /** Which PIN the count is for (`verifierTag`). A new PIN starts from zero. */
  tag: string;
  failures: number;
  /** What was left of the wait at `mark`. */
  leftMs: number;
  /** The reading of the forward-only clock when `leftMs` was right. Not saved. */
  mark: number;
}

interface Saved {
  v: 1;
  staff: Record<string, { t: string; f: number; w: number }>;
}

export interface ThrottleOptions {
  prefs: KeyValueStore;
  /** A clock that only moves forward and that nobody can set: `performance.now`. */
  mono?: () => number;
}

const KEY = 'pinThrottle';

function load(prefs: KeyValueStore, mark: number): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const saved = prefs.get(KEY);
  if (saved === null) return entries;
  try {
    const parsed = JSON.parse(saved) as Partial<Saved> | null;
    if (parsed?.v !== 1 || typeof parsed.staff !== 'object') return entries;
    for (const [staffId, value] of Object.entries(parsed.staff)) {
      const { t, f, w } = value as Partial<Saved['staff'][string]>;
      if (typeof t !== 'string' || !Number.isInteger(f) || typeof f !== 'number' || f < 1) continue;
      const failures = f;
      // A wait is never longer than this count allows, whatever the file says.
      const cap = waitAfter(failures);
      const leftMs =
        typeof w === 'number' && Number.isFinite(w) ? Math.min(Math.max(0, w), cap) : cap;
      entries.set(staffId, { tag: t, failures, leftMs, mark });
    }
  } catch {
    // Unreadable: start clean rather than lock everyone out of a restaurant.
  }
  return entries;
}

export function createPinThrottle(options: ThrottleOptions): PinThrottle {
  const { prefs } = options;
  const mono = options.mono ?? (() => performance.now());
  const entries = load(prefs, mono());

  function left(entry: Entry): number {
    // A clock that went backwards (it should not) gives the person no credit.
    const elapsed = Math.max(0, mono() - entry.mark);
    return Math.max(0, entry.leftMs - elapsed);
  }

  function save(): void {
    const staff: Saved['staff'] = {};
    const now = mono();
    for (const [staffId, entry] of entries) {
      entry.leftMs = left(entry);
      entry.mark = now;
      staff[staffId] = { t: entry.tag, f: entry.failures, w: Math.ceil(entry.leftMs) };
    }
    if (entries.size === 0) prefs.remove(KEY);
    else prefs.set(KEY, JSON.stringify({ v: 1, staff } satisfies Saved));
  }

  /** The count for this person's current PIN. A count for an older PIN is not theirs. */
  function current(staffId: string, tag: string): Entry | undefined {
    const entry = entries.get(staffId);
    return entry?.tag === tag ? entry : undefined;
  }

  return {
    waitMs(staffId, tag) {
      const entry = current(staffId, tag);
      return entry === undefined ? 0 : left(entry);
    },

    failures: (staffId, tag) => current(staffId, tag)?.failures ?? 0,

    begin(staffId, tag) {
      const entry = current(staffId, tag);
      if (entry !== undefined && left(entry) > 0) return false;
      const failures = (entry?.failures ?? 0) + 1;
      entries.set(staffId, { tag, failures, leftMs: waitAfter(failures), mark: mono() });
      save();
      return true;
    },

    succeed(staffId) {
      const entry = entries.get(staffId);
      if (entry === undefined) return 0;
      entries.delete(staffId);
      save();
      // The attempt that just succeeded was counted by `begin`: it is not a wrong one.
      return Math.max(0, entry.failures - 1);
    },

    checkpoint() {
      let waiting = false;
      for (const entry of entries.values()) waiting ||= entry.leftMs > 0;
      if (waiting) save();
    },

    keepOnly(staffIds) {
      const known = new Set(staffIds);
      let changed = false;
      for (const staffId of [...entries.keys()]) {
        if (!known.has(staffId)) changed = entries.delete(staffId) || changed;
      }
      if (changed) save();
    },
  };
}
