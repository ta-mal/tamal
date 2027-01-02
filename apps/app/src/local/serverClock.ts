/**
 * How far the tablet's clock is from the server's, as the last pull answer said
 * (`server_time`). A hold that the server writes ("pay by QR until 12:10") is read on the
 * server's clock, so a tablet running fast does not close a table under a guest who is still on
 * the payment page (#908). Zero until an answer arrives (a tablet that never synced has nothing
 * better than its own clock).
 */
let offsetMs = 0;
const MAX_OFFSET_MS = 3 * 3_600_000;
/** The last offset over the limit that no answer has confirmed yet. */
let doubtful: number | null = null;
/** Whether an answer of the server has set the offset since the app started (or a reset). */
let known = false;

/** Remembers the server's time from an answer that just arrived. */
export function noteServerTime(serverTime: string, tabletNowMs: number = Date.now()): void {
  const server = Date.parse(serverTime);
  if (Number.isNaN(server)) return;
  const offset = server - tabletNowMs;
  // An answer hours away from the tablet's own clock is taken only when the answer before it
  // said the same (within the limit): one wrong `server_time` moves nothing, while a tablet whose
  // clock really is hours off (wrong time zone) still reads holds on the server's clock.
  if (Math.abs(offset) > MAX_OFFSET_MS) {
    const agreed = doubtful !== null && Math.abs(offset - doubtful) <= MAX_OFFSET_MS;
    doubtful = offset;
    if (!agreed) return;
  }
  doubtful = null;
  offsetMs = offset;
  const first = !known;
  known = true;
  moved(first);
}

/**
 * #1770 (skeptic review r2): whether `onServerClock` is the server's clock yet. Until then it is
 * the tablet's own (after a reload, or offline since), so a screen that compares it with an
 * instant the server stamped (`received_at`) would mix two clocks.
 */
export const serverClockKnown = (): boolean => known;

/**
 * #1770: screens that show a day on the server's clock (Caja's "Esta caja se abrió ayer") read it
 * again when the offset moved by at least `MOVED_MS`; the few milliseconds every answer differs
 * by wake nobody.
 */
const MOVED_MS = 30_000;
let notifiedMs = 0;
let version = 0;
const listeners = new Set<() => void>();

/** `force`: tell listeners whatever the size of the move (the clock became known, or reset). */
function moved(force = false): void {
  if (!force && Math.abs(offsetMs - notifiedMs) < MOVED_MS) return;
  notifiedMs = offsetMs;
  version += 1;
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: a number that changes when the offset moved. */
export const serverClockMoves = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getVersion: (): number => version,
};

/** The tablet's reading of the clock, put on the server's clock. */
export function onServerClock(tabletMs: number): number {
  return tabletMs + offsetMs;
}

/**
 * #1649: a time the cashier read off the real clock (the server's), as this tablet's own clock
 * reads it: what `pickup_at` carries (the server puts it back on its own from the push's clocks).
 */
export function toTabletClock(serverMs: number): number {
  return serverMs - (onServerClock(0) - 0);
}

/**
 * TM-2153: what the tablet stamps on the facts it saves (orders, payments, shifts, the PIN
 * session itself). The offset is copied when a PIN session starts and kept until the next one:
 * the server checks `session.started_at <= act.at`, so every fact of a session must be on the
 * same clock as its `started_at`. A gap that becomes known mid-session applies from the next PIN.
 * Zero while no answer measured the gap.
 */
let stampOffsetMs = 0;
/** The session's PIN was typed before any answer measured the gap (just after a reload). */
let stampedUnknown = false;

/** A PIN was accepted: stamp with the server's clock as this tablet knows it now. */
export function startStamping(): void {
  stampOffsetMs = known ? offsetMs : 0;
  stampedUnknown = !known;
}

/**
 * Why this session must take the PIN again, or null. The server's clock as measured now is
 * `limitMs` or more away from the one the session stamps with, and:
 * - 'fixed': the session stamped with a gap and the tablet's hour was put right (what it stamps
 *   would now fall before its own `started_at`);
 * - 'learned': the PIN was typed before the gap was known (after a reload the gap of hours needs
 *   two agreeing answers), so the session stamps on the tablet's wrong clock: the next PIN
 *   stamps on the server's.
 * A session stamped on a right, measured clock (a gap of a few milliseconds) whose tablet clock
 * later jumps keeps going on its own clock, as before (#1776): the server files and flags it.
 */
export function stampingBroken(limitMs: number): 'fixed' | 'learned' | null {
  if (!known || Math.abs(offsetMs - stampOffsetMs) <= limitMs) return null;
  if (Math.abs(stampOffsetMs) > limitMs) return 'fixed';
  return stampedUnknown ? 'learned' : null;
}

/** The instant to write on a fact saved now. */
export function stampNow(): number {
  return Date.now() + stampOffsetMs;
}

/** A tablet reading put on the stamping clock. */
export function stampOf(tabletMs: number): number {
  return tabletMs + stampOffsetMs;
}

/**
 * A stamped instant put back on the tablet's own clock, for a wait this tablet counts on its own
 * clock (the band's "Unir", `joinMode`), so both sides of one wait read the same clock.
 */
export function tabletOfStamp(stampedMs: number): number {
  return stampedMs - stampOffsetMs;
}

/** A stamped instant, put on the server's clock as it reads now (for holds the server wrote). */
export function stampedToServer(stampedMs: number): number {
  return stampedMs + (offsetMs - stampOffsetMs);
}

export function resetServerClock(): void {
  stampOffsetMs = 0;
  stampedUnknown = false;
  offsetMs = 0;
  doubtful = null;
  known = false;
  moved(true);
}
