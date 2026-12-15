import { afterEach, describe, expect, it } from 'vitest';
import { noteServerTime, onServerClock, resetServerClock } from './serverClock';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const HOUR = 3_600_000;

afterEach(resetServerClock);

describe('the server clock (#908, #935)', () => {
  it('puts the tablet’s reading on the server’s clock by the last offset', () => {
    noteServerTime('2026-12-15T12:00:30Z', NOW);
    expect(onServerClock(NOW)).toBe(NOW + 30_000);
  });

  it('ignores a server_time hours away: a wrong answer must not move every hold', () => {
    noteServerTime('2026-12-15T12:00:30Z', NOW);
    noteServerTime(new Date(NOW + 5 * HOUR).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW + 30_000);
    noteServerTime(new Date(NOW - 5 * HOUR).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW + 30_000);
  });

  it('keeps no offset when the first answer is wrong, and ignores text that is no time', () => {
    noteServerTime('2031-01-01T00:00:00Z', NOW);
    noteServerTime('not a time', NOW);
    expect(onServerClock(NOW)).toBe(NOW);
  });

  it('takes an offset of a few minutes, a tablet whose clock is off', () => {
    noteServerTime(new Date(NOW - 20 * 60_000).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW - 20 * 60_000);
  });
});
