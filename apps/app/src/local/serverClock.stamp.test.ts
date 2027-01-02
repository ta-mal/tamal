import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  noteServerTime,
  resetServerClock,
  stampedToServer,
  stampNow,
  stampingBroken,
  stampOf,
  startStamping,
} from './serverClock';

/**
 * TM-2153: the tablet stamps what it saves with the server's clock as it was when the PIN
 * session started, one offset for the whole session (the server checks `started_at <= at`).
 */

const NOW = Date.parse('2026-12-28T10:00:00Z');
const HOUR = 3_600_000;

afterEach(() => {
  resetServerClock();
  vi.useRealTimers();
});

describe('stamping with the corrected clock, frozen per PIN session (TM-2153)', () => {
  it('stamps with the tablet clock while no answer measured the gap', () => {
    vi.useFakeTimers({ now: NOW });
    startStamping();
    expect(stampNow()).toBe(NOW);
    expect(stampOf(NOW + 5)).toBe(NOW + 5);
  });

  it('a tablet 27 h ahead stamps on the server clock from the PIN on', () => {
    vi.useFakeTimers({ now: NOW + 27 * HOUR });
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    startStamping();
    expect(stampNow()).toBe(NOW);
    expect(stampOf(NOW + 27 * HOUR + 60_000)).toBe(NOW + 60_000);
  });

  it('a gap that becomes known mid-session applies from the next PIN', () => {
    vi.useFakeTimers({ now: NOW + 27 * HOUR });
    startStamping();
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    expect(stampNow()).toBe(NOW + 27 * HOUR);
    startStamping();
    expect(stampNow()).toBe(NOW);
  });

  it('a reset forgets the stamping offset', () => {
    vi.useFakeTimers({ now: NOW + 27 * HOUR });
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    startStamping();
    resetServerClock();
    expect(stampNow()).toBe(NOW + 27 * HOUR);
  });

  it('puts a stamped instant on the server clock as it reads now', () => {
    // Stamped at the session's offset (0), the answer arrived later and moved the offset.
    vi.useFakeTimers({ now: NOW });
    startStamping();
    noteServerTime(new Date(NOW + 20_000).toISOString(), NOW);
    expect(stampedToServer(stampNow())).toBe(NOW + 20_000);
    // Stamped on the corrected clock already: nothing is added twice.
    noteServerTime(new Date(NOW + 27 * HOUR - 20_000 + 20_000).toISOString(), NOW);
    startStamping();
    expect(stampedToServer(stampNow())).toBe(stampNow());
  });

  it('the hour fixed mid-session breaks the stamping: the PIN is asked again', () => {
    vi.useFakeTimers({ now: NOW + 27 * HOUR });
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    startStamping();
    expect(stampingBroken(270_000)).toBeNull();
    // the cashier sets the tablet's clock right: the next answer measures no gap
    noteServerTime(new Date(NOW).toISOString(), NOW);
    expect(stampingBroken(270_000)).toBe('fixed');
    startStamping();
    expect(stampingBroken(270_000)).toBeNull();
  });

  it('a PIN typed before the gap was known is asked again once the gap is learned', () => {
    vi.useFakeTimers({ now: NOW + 27 * HOUR });
    startStamping(); // just after a reload: no answer yet
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    expect(stampingBroken(270_000)).toBe('learned');
    startStamping();
    expect(stampingBroken(270_000)).toBeNull();
    expect(stampNow()).toBe(NOW);
  });

  it('a session stamped on a measured right clock is not broken when the tablet clock jumps', () => {
    vi.useFakeTimers({ now: NOW });
    noteServerTime(new Date(NOW).toISOString(), NOW);
    startStamping();
    vi.setSystemTime(NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    noteServerTime(new Date(NOW).toISOString(), NOW + 27 * HOUR);
    expect(stampingBroken(270_000)).toBeNull();
  });

  it('is the identity in tests that never measured a gap', () => {
    expect(stampedToServer(NOW)).toBe(NOW);
  });
});
