import { describe, expect, it } from 'vitest';
import { businessDate } from './businessDate';
import { PosError } from './errors';
import {
  compareInstants,
  epochMicros,
  epochMillis,
  instantFromMicros,
  instantOf,
  laterOf,
  nextClock,
  wireInstant,
} from './instant';
import { compareCodePoints, pythonJson, wireDecimal } from './text';
import { uuidv7 } from './uuid';

describe('instants', () => {
  it('compares two texts of the same moment as equal, whatever their offset', () => {
    expect(compareInstants('2026-12-01T14:00:00-06:00', '2026-12-01T20:00:00Z')).toBe(0);
    expect(compareInstants('2026-12-01T20:00:00.123Z', '2026-12-01T20:00:00.123000+00:00')).toBe(0);
    expect(compareInstants('2026-12-01T21:30:00+01:30', '2026-12-01T20:00:00Z')).toBe(0);
    expect(epochMillis('2026-12-01T14:00:00-06:00')).toBe(Date.UTC(2026, 11, 1, 20));
  });

  it('keeps the microseconds a JavaScript Date would drop', () => {
    expect(compareInstants('2026-12-01T20:00:00.000001Z', '2026-12-01T20:00:00Z')).toBeGreaterThan(
      0,
    );
    expect(epochMicros('2026-12-01T20:00:00.123456Z') % 1_000_000).toBe(123_456);
    // What is beyond the microsecond is cut, as the server cuts it.
    expect(epochMicros('2026-12-01T20:00:00.1234567Z')).toBe(
      epochMicros('2026-12-01T20:00:00.123456Z'),
    );
  });

  // Each pair was written by the server's own models (pydantic) for the text on the left.
  it.each([
    ['2026-12-01T20:00:00.123Z', '2026-12-01T20:00:00.123000Z'],
    ['2026-12-01T20:00:00Z', '2026-12-01T20:00:00Z'],
    ['2026-12-01T20:00:00.000Z', '2026-12-01T20:00:00Z'],
    ['2026-12-01T14:00:00-06:00', '2026-12-01T14:00:00-06:00'],
    ['2026-12-01T14:00:00.123456-06:00', '2026-12-01T14:00:00.123456-06:00'],
    ['2026-12-01T20:00:00+00:00', '2026-12-01T20:00:00Z'],
    ['2026-12-01T20:00:00.100000+00:00', '2026-12-01T20:00:00.100000Z'],
    ['2026-12-01T20:00:00.000001+05:30', '2026-12-01T20:00:00.000001+05:30'],
    ['2026-12-01 20:00:00Z', '2026-12-01T20:00:00Z'],
    ['2026-12-01T20:00Z', '2026-12-01T20:00:00Z'],
    ['2026-12-01t20:00:00z', '2026-12-01T20:00:00Z'],
    ['2026-12-01T20:00:00-00:00', '2026-12-01T20:00:00Z'],
    ['2026-12-01T20:00:00+0000', '2026-12-01T20:00:00Z'],
  ])('writes %s as the server does: %s', (given, written) => {
    expect(wireInstant(given)).toBe(written);
  });

  it("writes the device clock in the server's own text, so nothing changes on the way back", () => {
    const noon = Date.UTC(2026, 11, 1, 20, 0, 0);
    expect(instantOf(noon)).toBe('2026-12-01T20:00:00Z');
    expect(instantOf(noon + 7)).toBe('2026-12-01T20:00:00.007000Z');
    expect(instantOf(new Date(noon + 123))).toBe('2026-12-01T20:00:00.123000Z');
    for (const ms of [noon, noon + 1, noon + 999]) {
      expect(wireInstant(instantOf(ms))).toBe(instantOf(ms));
      expect(epochMillis(instantOf(ms))).toBe(ms);
    }
    expect(instantFromMicros(noon * 1000 + 123_456)).toBe('2026-12-01T20:00:00.123456Z');
  });

  it('refuses what is not an instant with an offset', () => {
    for (const text of ['2026-12-01', '2026-12-01T20:00:00', 'ayer', '']) {
      expect(() => epochMicros(text)).toThrow(PosError);
    }
    expect(() => instantOf(Number.NaN)).toThrow(PosError);
  });

  it('gives a changed fact a clock that is never behind the one it had', () => {
    const now = '2026-12-01T20:00:00Z';
    expect(nextClock(null, now)).toBe(now);
    expect(nextClock('2026-12-01T19:59:59Z', now)).toBe(now);
    // The device's clock is not after the clock the fact has: one millisecond after that one.
    expect(nextClock(now, now)).toBe('2026-12-01T20:00:00.001000Z');
    expect(nextClock('2026-12-01T20:00:05.123456Z', now)).toBe('2026-12-01T20:00:05.124456Z');
    expect(nextClock('2026-12-01T14:00:07-06:00', now)).toBe('2026-12-01T20:00:07.001000Z');
  });

  it('picks the later of two instants, and the first when they are the same', () => {
    expect(laterOf('2026-12-01T20:00:00Z', '2026-12-01T20:00:01Z')).toBe('2026-12-01T20:00:01Z');
    expect(laterOf('2026-12-01T14:00:00-06:00', '2026-12-01T20:00:00Z')).toBe(
      '2026-12-01T14:00:00-06:00',
    );
  });
});

describe('the business date', () => {
  const at = (time: string) => `2026-12-02T${time}-06:00`; // Mexico City
  it('gives a sale before the cutoff to the day before', () => {
    expect(businessDate(at('01:30:00'), 'America/Mexico_City', '05:00:00')).toBe('2026-12-01');
    expect(businessDate(at('04:59:59.999'), 'America/Mexico_City', '05:00:00')).toBe('2026-12-01');
    expect(businessDate(at('05:00:00'), 'America/Mexico_City', '05:00:00')).toBe('2026-12-02');
    expect(businessDate(at('23:59:59'), 'America/Mexico_City', '05:00')).toBe('2026-12-02');
  });

  it("uses the location's time zone, not the device's and not the instant's offset", () => {
    // 20:00 UTC on December 1st is the 1st in Mexico and already the 2nd in Kolkata.
    const instant = '2026-12-01T20:00:00Z';
    expect(businessDate(instant, 'America/Mexico_City', '05:00:00')).toBe('2026-12-01');
    expect(businessDate(instant, 'Asia/Kolkata', '05:00:00')).toBe('2026-12-01');
    expect(businessDate('2026-12-01T23:45:00Z', 'Asia/Kolkata', '05:00:00')).toBe('2026-12-02');
    // New Year's Eve at one in the morning still belongs to the old year.
    expect(businessDate('2027-01-01T07:00:00Z', 'America/Mexico_City', '05:00:00')).toBe(
      '2026-12-31',
    );
  });

  it('refuses a time zone or a cutoff it cannot read', () => {
    expect(() => businessDate(at('10:00:00'), 'Marte/Olimpo', '05:00:00')).toThrow(PosError);
    expect(() => businessDate(at('10:00:00'), 'America/Mexico_City', 'cinco')).toThrow(PosError);
  });
});

describe('text as the server writes it', () => {
  it('writes JSON like Python: keys in order, spaces after the marks, ASCII only', () => {
    expect(pythonJson({ b: [1, 'x'], a: null, c: true, g: 3 })).toBe(
      '{"a": null, "b": [1, "x"], "c": true, "g": 3}',
    );
    expect(pythonJson({ note: 'ñ 😀 \u007f   tab\t "q" \\' })).toBe(
      '{"note": "\\u00f1 \\ud83d\\ude00 \\u007f \\u2028 tab\\t \\"q\\" \\\\"}',
    );
    expect(() => pythonJson(1.5)).toThrow(RangeError);
  });

  it('orders strings by code point, as Python does, not by UTF-16 unit', () => {
    // An emoji is above U+FFFF; JavaScript's `<` would put it before the full-width letter.
    expect(['ｅ', '😀'].sort()).toEqual(['😀', 'ｅ']);
    expect(compareCodePoints('😀', 'ｅ')).toBeGreaterThan(0);
    expect(['😀', 'ｅ'].sort(compareCodePoints)).toEqual(['ｅ', '😀']);
    expect(compareCodePoints('a', 'b')).toBeLessThan(0);
    expect(compareCodePoints('ab', 'a')).toBeGreaterThan(0);
    expect(compareCodePoints('taco', 'taco')).toBe(0);
  });

  it('writes a decimal in its shortest form', () => {
    expect(wireDecimal('010.50')).toBe('10.5');
    expect(wireDecimal('3.0')).toBe('3');
    expect(wireDecimal('0.350')).toBe('0.35');
    expect(wireDecimal('-0.0')).toBe('0');
    expect(wireDecimal('100')).toBe('100');
    expect(() => wireDecimal('1,5')).toThrow(RangeError);
  });
});

describe('ids', () => {
  it('are UUIDs of version 7 that carry their time', () => {
    const ms = Date.UTC(2026, 11, 1, 20) + 5_000_000;
    const id = uuidv7(ms);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Number.parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(ms);
  });

  it('sort in the order they were made, also inside one millisecond and with the clock set back', () => {
    const ms = Date.UTC(2027, 0, 1);
    const ids = [
      ...Array.from({ length: 5000 }, () => uuidv7(ms)),
      uuidv7(ms - 60_000), // the clock went back a minute
      uuidv7(ms - 59_000),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
  });
});
