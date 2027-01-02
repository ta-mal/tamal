import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  noteServerTime,
  resetServerClock,
  startStamping,
  stampNow,
} from '../../../local/serverClock';
import { createServeQueue, type ServeCommands } from './serveQueue';

/**
 * TM-2153 (skeptic round 3): a "Lista para servir" tap is dated on the stamping clock, the clock
 * of the PIN session's `started_at`. On a tablet 27 h behind that measured its gap, a tap dated on
 * the tablet's own clock would fall 27 h before the session: the server could not prove it
 * (`identity_unverified`) and the kitchen would read it a day off.
 */

const SERVER = Date.parse('2026-12-28T20:00:00Z');
const HOUR = 3_600_000;

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

describe('a served tap on a tablet whose clock is behind (TM-2153)', () => {
  it('is dated on the stamping clock, not on the tablet’s own', async () => {
    vi.useFakeTimers({ now: SERVER - 27 * HOUR });
    noteServerTime(new Date(SERVER).toISOString(), SERVER - 27 * HOUR);
    noteServerTime(new Date(SERVER).toISOString(), SERVER - 27 * HOUR);
    startStamping();
    const sessionStarted = stampNow();
    const taps: number[] = [];
    const commands: ServeCommands = {
      markServed: (_orderId, _lineIds, tappedAt) => {
        taps.push(tappedAt ?? Number.NaN);
        return Promise.resolve();
      },
    };
    const queue = createServeQueue(() => undefined, 5_000);
    await queue.hold([{ orderId: 'o1', lineIds: ['l1'] }], commands);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(taps).toHaveLength(1);
    expect(taps[0]).toBeGreaterThanOrEqual(sessionStarted);
    expect(Math.abs((taps[0] ?? 0) - SERVER)).toBeLessThan(10_000);
  });
});
