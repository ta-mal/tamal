import { afterEach, describe, expect, it } from 'vitest';
import { noteServerTime, onServerClock, resetServerClock, toTabletClock } from './serverClock';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const HOUR = 3_600_000;

afterEach(resetServerClock);

describe('the server clock (#908, #935)', () => {
  it('puts the tablet’s reading on the server’s clock by the last offset', () => {
    noteServerTime('2026-12-15T12:00:30Z', NOW);
    expect(onServerClock(NOW)).toBe(NOW + 30_000);
  });

  it('puts a time the cashier read on the real clock back on the tablet’s own (#1649)', () => {
    noteServerTime('2026-12-15T12:00:30Z', NOW);
    expect(toTabletClock(NOW + 30_000 + 600_000)).toBe(NOW + 600_000);
    expect(toTabletClock(onServerClock(NOW))).toBe(NOW);
  });

  it('ignores a server_time hours away: a wrong answer must not move every hold', () => {
    noteServerTime('2026-12-15T12:00:30Z', NOW);
    noteServerTime(new Date(NOW + 5 * HOUR).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW + 30_000);
    noteServerTime(new Date(NOW - 5 * HOUR).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW + 30_000);
  });

  it('one wild first answer moves nothing, and text that is no time is ignored', () => {
    noteServerTime('2031-01-01T00:00:00Z', NOW);
    noteServerTime('not a time', NOW);
    expect(onServerClock(NOW)).toBe(NOW);
  });

  it('a tablet really hours off (wrong time zone) follows the server once two answers agree', () => {
    const six = new Date(NOW + 6 * HOUR).toISOString();
    noteServerTime(six, NOW);
    expect(onServerClock(NOW)).toBe(NOW);
    noteServerTime(six, NOW);
    expect(onServerClock(NOW)).toBe(NOW + 6 * HOUR);
  });

  it('wild answers that disagree with each other are never taken', () => {
    noteServerTime(new Date(NOW + 6 * HOUR).toISOString(), NOW);
    noteServerTime(new Date(NOW - 9 * HOUR).toISOString(), NOW);
    noteServerTime(new Date(NOW + 20 * HOUR).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW);
  });

  it('takes an offset of a few minutes, a tablet whose clock is off', () => {
    noteServerTime(new Date(NOW - 20 * 60_000).toISOString(), NOW);
    expect(onServerClock(NOW)).toBe(NOW - 20 * 60_000);
  });
});
