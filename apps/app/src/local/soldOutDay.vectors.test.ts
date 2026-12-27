import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shownAvailable, soldOutEndsAt } from './soldOutDay';

/**
 * #1728: when a mark "Por hoy" ends and whether a dish shows for sale, read as on the server:
 * both suites read the same cases (`packages/pos-core/tests/vectors/sold_out_day.json`,
 * `test_sold_out_day_1728.py`).
 */
interface Spec {
  ends: { name: string; changed_at: string; timezone: string; cutoff: string; ends_at: string }[];
  shown: {
    name: string;
    available: boolean;
    ends_at: string | null;
    now: string;
    shown: boolean;
  }[];
}

const spec = JSON.parse(
  readFileSync(
    new URL('../../../../packages/pos-core/tests/vectors/sold_out_day.json', import.meta.url),
    'utf8',
  ),
) as Spec;

describe('a mark "Por hoy" ends at the next business day start, as on the server', () => {
  it.each(spec.ends)('$name', (c) => {
    const ends = soldOutEndsAt(c.changed_at, c.timezone, c.cutoff);
    expect(Date.parse(ends)).toBe(Date.parse(c.ends_at));
    expect(ends.endsWith('Z')).toBe(true);
  });

  it('reads a cutoff with seconds as the server sends it ("05:00:00")', () => {
    expect(soldOutEndsAt('2026-12-26T21:04:00-06:00', 'America/Mexico_City', '05:00:00')).toBe(
      '2026-12-27T11:00:00.000Z',
    );
  });
});

describe('a dish shows for sale from the end on the server clock', () => {
  it.each(spec.shown)('$name', (c) => {
    expect(shownAvailable(c.available, c.ends_at, Date.parse(c.now))).toBe(c.shown);
  });
});
