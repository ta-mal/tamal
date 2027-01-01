/**
 * Wrong PINs, per person on this tablet.
 *
 * Five wrong PINs in a row make that person wait a minute; each wrong PIN after that doubles the
 * wait, up to 15 minutes. One person's mistakes never stop the others from selling. A right PIN
 * clears the count. The state is kept on the device, so closing the app does not reset it.
 *
 * Time. The device's date can be moved, so a wait is also measured on the page's own steady
 * counter (`performance.now()`), which the date cannot change: a date moved forward never ends a
 * wait while the page stays open, and a date moved backwards never shortens one. A page that
 * loads a wait another page saved (or a restarted app) has only the date to go by; it then
 * measures what is left on its own counter from there on. A date moved forward before the app
 * is restarted still ends a wait: the browser has no steady clock that survives a restart
 * (docs/decisions/pos-auth-pairing.md, 2026-12-13, #627).
 */

export const FREE_TRIES = 5;
const FIRST_WAIT_MS = 60_000;
const MAX_WAIT_MS = 15 * 60_000;

/** What the clocks say now: the date, the page's steady counter, and which page load it is. */
export interface Clock {
  wall: number;
  mono: number;
  /** The page load's start (`performance.timeOrigin`): a counter reading is only for this one. */
  origin: number;
}

export function readClock(): Clock {
  return { wall: Date.now(), mono: performance.now(), origin: performance.timeOrigin };
}

export interface Tries {
  wrong: number;
  /** When the last wrong PIN was typed, by the device's date. */
  lastAt: number;
  /** How long the person waits from `lastAt` (0 when they do not). */
  waitMs: number;
  /** The page load and counter reading of `lastAt` (0: unknown, an older state). */
  origin: number;
  mono: number;
}

export const NO_TRIES: Tries = { wrong: 0, lastAt: 0, waitMs: 0, origin: 0, mono: 0 };

export function afterWrong(tries: Tries, clock: Clock): Tries {
  const wrong = tries.wrong + 1;
  const over = wrong - FREE_TRIES;
  const waitMs = over < 0 ? 0 : Math.min(FIRST_WAIT_MS * 2 ** over, MAX_WAIT_MS);
  return { wrong, lastAt: clock.wall, waitMs, origin: clock.origin, mono: clock.mono };
}

/**
 * #2190: the wait one more wrong PIN would cost, to warn once a lock has ended (0: the free tries
 * are not used up yet, so there is nothing to warn of).
 */
export function nextWaitMs(tries: Tries): number {
  return tries.wrong < FREE_TRIES ? 0 : afterWrong(tries, { wall: 0, mono: 0, origin: 0 }).waitMs;
}

/** Milliseconds this person still waits (0: they may type). */
export function waitLeft(tries: Tries, clock: Clock): number {
  if (tries.waitMs === 0) return 0;
  // The same page load that saved the wait: only the steady counter counts, so the date moved
  // either way changes nothing.
  if (tries.origin === clock.origin && clock.mono >= tries.mono) {
    return Math.max(0, tries.mono + tries.waitMs - clock.mono);
  }
  // Another page load (or an older state): the date, and a date moved backwards counts the
  // whole wait again (`Tablet.reanchor` then saves it on this page's counter).
  return clock.wall < tries.lastAt
    ? tries.waitMs
    : Math.max(0, tries.lastAt + tries.waitMs - clock.wall);
}

/** Re-anchors a wait this page did not start on its own counter, from what the date says is left. */
export function anchored(tries: Tries, clock: Clock): Tries {
  if (tries.waitMs === 0 || tries.origin === clock.origin) return tries;
  const left = waitLeft(tries, clock);
  return { ...tries, lastAt: clock.wall, waitMs: left, origin: clock.origin, mono: clock.mono };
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
    ? {
        wrong: v.wrong,
        lastAt: v.lastAt,
        waitMs: Math.min(v.waitMs, MAX_WAIT_MS),
        origin: ok(v.origin) ? v.origin : 0,
        mono: ok(v.mono) ? v.mono : 0,
      }
    : NO_TRIES;
}
