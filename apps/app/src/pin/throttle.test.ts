import { describe, expect, it } from 'vitest';
import {
  afterWrong,
  anchored,
  nextWaitMs,
  NO_TRIES,
  parseTries,
  triesLeft,
  waitLeft,
  type Clock,
  type Tries,
} from './throttle';

/** A page load's clock: `wall` is the device's date, `mono` the page's own steady counter. */
const T0: Clock = { wall: 1_000_000, mono: 5_000, origin: 111 };
const later = (c: Clock, ms: number): Clock => ({ ...c, wall: c.wall + ms, mono: c.mono + ms });

function wrongTimes(n: number, at: Clock = T0): Tries {
  let t = NO_TRIES;
  for (let i = 0; i < n; i += 1) t = afterWrong(t, at);
  return t;
}

describe('wrong PINs', () => {
  it('lets four wrong PINs go by, and says how many are left', () => {
    const t = wrongTimes(4);
    expect(waitLeft(t, T0)).toBe(0);
    expect(triesLeft(t)).toBe(1);
  });

  it('makes the person wait a minute after the fifth', () => {
    const t = wrongTimes(5);
    expect(waitLeft(t, T0)).toBe(60_000);
    expect(waitLeft(t, later(T0, 59_000))).toBe(1_000);
    expect(waitLeft(t, later(T0, 60_000))).toBe(0);
  });

  it('doubles the wait for each wrong PIN after that, up to 15 minutes', () => {
    expect(wrongTimes(6).waitMs).toBe(120_000);
    expect(wrongTimes(7).waitMs).toBe(240_000);
    expect(wrongTimes(30).waitMs).toBe(900_000);
  });

  it('knows the wait one more wrong PIN would cost, once the free tries are used (#2190)', () => {
    expect(nextWaitMs(wrongTimes(4))).toBe(0);
    expect(nextWaitMs(wrongTimes(5))).toBe(afterWrong(wrongTimes(5), T0).waitMs);
    expect(nextWaitMs(wrongTimes(5))).toBe(120_000);
    expect(nextWaitMs(wrongTimes(6))).toBe(240_000);
    expect(nextWaitMs(wrongTimes(30))).toBe(900_000);
  });

  it('does not shorten a wait when the clock is moved back', () => {
    const t = wrongTimes(5);
    expect(waitLeft(t, { ...T0, wall: T0.wall - 3_600_000 })).toBe(60_000);
    const back: Clock = { wall: 10, mono: 9_000, origin: 222 };
    expect(waitLeft(anchored(t, back), later(back, 30_000))).toBe(30_000);
  });

  it('does not end a wait when the clock is moved forward on the same page', () => {
    const t = wrongTimes(5);
    // An hour on the date, one second on the page's own steady counter.
    const jumped: Clock = { wall: T0.wall + 3_600_000, mono: T0.mono + 1_000, origin: T0.origin };
    expect(waitLeft(t, jumped)).toBe(59_000);
    expect(waitLeft(t, { ...jumped, mono: T0.mono + 60_000 })).toBe(0);
  });

  it('does not hold a finished wait when the date is moved back on the same page', () => {
    const t = wrongTimes(5);
    const done = later(T0, 2 * 3_600_000);
    expect(waitLeft(t, { ...done, wall: T0.wall - 86_400_000 })).toBe(0);
  });

  it('keeps counting steadily when another tab saved the wait', () => {
    const saved = wrongTimes(5); // by the page with origin 111
    const mine: Clock = { wall: T0.wall + 10_000, mono: 800, origin: 222 };
    const here = anchored(saved, mine);
    expect(waitLeft(here, mine)).toBe(50_000);
    // The date is then moved an hour forward: this page still waits what was left.
    const jumped: Clock = { wall: mine.wall + 3_600_000, mono: mine.mono + 1_000, origin: 222 };
    expect(waitLeft(here, jumped)).toBe(49_000);
  });

  it('reads a stored state defensively', () => {
    expect(parseTries(null)).toEqual(NO_TRIES);
    expect(parseTries({ wrong: 'x' })).toEqual(NO_TRIES);
    expect(parseTries({ wrong: 6, lastAt: 5, waitMs: 1e12 }).waitMs).toBe(900_000);
  });
});
