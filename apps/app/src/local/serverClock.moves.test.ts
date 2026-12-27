import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteServerTime, resetServerClock, serverClockMoves } from './serverClock';

/**
 * #1770: Caja reads the drawer's day again when the pulls move the tablet onto the server's
 * clock, not only on its minute tick; the milliseconds every answer differs by wake nobody.
 */
const T = Date.parse('2026-12-27T14:05:00Z');

afterEach(() => {
  resetServerClock();
});

describe("the server clock's moves (#1770)", () => {
  it('tells listeners when the offset moves 30 s or more, never for a few milliseconds', () => {
    const listener = vi.fn();
    const stop = serverClockMoves.subscribe(listener);
    const before = serverClockMoves.getVersion();
    noteServerTime(new Date(T + 40).toISOString(), T); // 40 ms: nothing
    expect(listener).not.toHaveBeenCalled();
    noteServerTime(new Date(T + 2 * 3_600_000).toISOString(), T); // 2 hours: a move
    expect(listener).toHaveBeenCalledTimes(1);
    expect(serverClockMoves.getVersion()).toBe(before + 1);
    noteServerTime(new Date(T + 2 * 3_600_000 + 500).toISOString(), T); // 0.5 s more: nothing
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    resetServerClock();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
