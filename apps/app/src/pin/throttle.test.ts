import { describe, expect, it } from 'vitest';
import {
  afterWrong,
  anchored,
  NO_TRIES,
  parseTries,
  triesLeft,
  waitLeft,
  type Tries,
} from './throttle';

function wrongTimes(n: number, at = 1_000_000): Tries {
  let t = NO_TRIES;
  for (let i = 0; i < n; i += 1) t = afterWrong(t, at);
  return t;
}

describe('wrong PINs', () => {
  it('lets four wrong PINs go by, and says how many are left', () => {
    const t = wrongTimes(4);
    expect(waitLeft(t, 1_000_000)).toBe(0);
    expect(triesLeft(t)).toBe(1);
  });

  it('makes the person wait a minute after the fifth', () => {
    const t = wrongTimes(5);
    expect(waitLeft(t, 1_000_000)).toBe(60_000);
    expect(waitLeft(t, 1_000_000 + 59_000)).toBe(1_000);
    expect(waitLeft(t, 1_000_000 + 60_000)).toBe(0);
  });

  it('doubles the wait for each wrong PIN after that, up to 15 minutes', () => {
    expect(wrongTimes(6).waitMs).toBe(120_000);
    expect(wrongTimes(7).waitMs).toBe(240_000);
    expect(wrongTimes(30).waitMs).toBe(900_000);
  });

  it('does not shorten a wait when the clock is moved back', () => {
    const t = wrongTimes(5);
    expect(waitLeft(t, 1_000_000 - 3_600_000)).toBe(60_000);
    expect(waitLeft(anchored(t, 10), 10 + 30_000)).toBe(30_000);
  });

  it('reads a stored state defensively', () => {
    expect(parseTries(null)).toEqual(NO_TRIES);
    expect(parseTries({ wrong: 'x' })).toEqual(NO_TRIES);
    expect(parseTries({ wrong: 6, lastAt: 5, waitMs: 1e12 }).waitMs).toBe(900_000);
  });
});
