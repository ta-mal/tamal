import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { resetServerClock, noteServerTime } from './serverClock';
import {
  noteScreens,
  resetScreens,
  screenReaches,
  screenRule,
  showStation,
  shownStation,
  subscribeForTest,
} from './stationScreens';

/**
 * TM-2116 "recibe-en-pantalla", read as on the server: both suites read the same cases
 * (`packages/pos-core/tests/vectors/station_screen.json`, `test_station_screen_2116.py`).
 */
interface Case {
  name: string;
  on: boolean;
  seen_ago_s: number | null;
  online: boolean;
  expect: boolean;
}
const VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/station_screen.json', import.meta.url),
    'utf8',
  ),
) as { now: string; cases: Case[] };
const NOW = Date.parse(VECTORS.now);

describe('station_screen vectors (TM-2116)', () => {
  for (const c of VECTORS.cases) {
    it(c.name, () => {
      expect(
        screenRule({
          on: c.on,
          seenAtMs: c.seen_ago_s === null ? null : NOW - c.seen_ago_s * 1000,
          nowMs: NOW,
          online: c.online,
        }),
      ).toBe(c.expect);
    });
  }
});

describe('what a pull says about the Cocina screens', () => {
  const cocina = { id: 'c0c1', receives_on_screen: true };
  afterEach(() => {
    resetScreens();
    resetServerClock();
  });

  it('a screen the server saw a moment ago reaches; on the server clock, not the tablet', () => {
    // The tablet runs 10 minutes slow: the server's clock is what counts.
    const tablet = NOW - 600_000;
    noteServerTime(VECTORS.now, tablet);
    noteScreens(
      [{ station_id: 'c0c1', seen_at: new Date(NOW - 5_000).toISOString() }],
      VECTORS.now,
    );
    expect(screenReaches(cocina, true, tablet)).toBe(true);
    expect(screenReaches(cocina, true, tablet + 120_000)).toBe(false);
    expect(screenReaches({ ...cocina, receives_on_screen: false }, true, tablet)).toBe(false);
    expect(screenReaches(cocina, false, tablet)).toBe(false);
  });

  it('before any pull told the server clock nothing reaches', () => {
    const now = new Date().toISOString();
    noteScreens([{ station_id: 'c0c1', seen_at: now }], now);
    expect(screenReaches(cocina, true)).toBe(false);
  });

  it('a pull that names no screen forgets the ones before', () => {
    noteServerTime(VECTORS.now, NOW);
    noteScreens([{ station_id: 'c0c1', seen_at: VECTORS.now }], VECTORS.now);
    noteScreens([], VECTORS.now);
    expect(screenReaches(cocina, true, NOW)).toBe(false);
  });

  it('screens are told only when the set of live screens changes', () => {
    const told: number[] = [];
    const later = (s: number) => new Date(NOW + s * 1000).toISOString();
    const stop = subscribeForTest(() => told.push(1));
    noteScreens([{ station_id: 'c0c1', seen_at: VECTORS.now }], VECTORS.now);
    // The screen keeps pulling: nothing new to draw.
    noteScreens([{ station_id: 'c0c1', seen_at: later(5) }], later(5));
    expect(told).toHaveLength(1);
    // It stopped: two minutes after its last pull it drops out, and screens hear it.
    noteScreens([{ station_id: 'c0c1', seen_at: later(5) }], later(125));
    expect(told).toHaveLength(2);
    stop();
  });

  it('the Cocina screen names its station until it closes', () => {
    showStation('c0c1');
    expect(shownStation()).toBe('c0c1');
    showStation(null);
    expect(shownStation()).toBeNull();
  });
});
