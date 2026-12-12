/**
 * Wrong PINs, per person on this tablet.
 *
 * Five wrong PINs in a row make that person wait a minute; each wrong PIN after that doubles the
 * wait, up to 15 minutes. One person's mistakes never stop the others from selling. A right PIN
 * clears the count. The state is kept on the device, so closing the app does not reset it, and a
 * clock moved backwards does not shorten a wait.
 */

export const FREE_TRIES = 5;
const FIRST_WAIT_MS = 60_000;
const MAX_WAIT_MS = 15 * 60_000;

export interface Tries {
  wrong: number;
  /** When the last wrong PIN was typed, by the device's clock. */
  lastAt: number;
  /** How long the person waits from `lastAt` (0 when they do not). */
  waitMs: number;
}

export const NO_TRIES: Tries = { wrong: 0, lastAt: 0, waitMs: 0 };

export function afterWrong(tries: Tries, now: number): Tries {
  const wrong = tries.wrong + 1;
  const over = wrong - FREE_TRIES;
  const waitMs = over < 0 ? 0 : Math.min(FIRST_WAIT_MS * 2 ** over, MAX_WAIT_MS);
  return { wrong, lastAt: now, waitMs };
}

/** Milliseconds this person still waits (0: they may type). */
// TODO: #627 a clock moved forward ends the wait, and two tabs count apart.
export function waitLeft(tries: Tries, now: number): number {
  if (tries.waitMs === 0) return 0;
  // A clock moved backwards: count the whole wait again from now.
  if (now < tries.lastAt) return tries.waitMs;
  return Math.max(0, tries.lastAt + tries.waitMs - now);
}

/** If the clock went back, re-anchor the wait at `now` so it is never shortened. */
export function anchored(tries: Tries, now: number): Tries {
  return now < tries.lastAt ? { ...tries, lastAt: now } : tries;
}

/** What is left before the wait, to say "te quedan 2 intentos". */
export function triesLeft(tries: Tries): number {
  return Math.max(0, FREE_TRIES - tries.wrong);
}

export function parseTries(value: unknown): Tries {
  if (typeof value !== 'object' || value === null) return NO_TRIES;
  const v = value as Partial<Tries>;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  return ok(v.wrong) && ok(v.lastAt) && ok(v.waitMs)
    ? { wrong: v.wrong, lastAt: v.lastAt, waitMs: Math.min(v.waitMs, MAX_WAIT_MS) }
    : NO_TRIES;
}
