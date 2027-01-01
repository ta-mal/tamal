import type { Centavos, FloatCorrection, Shift, ShiftClose } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { standingCorrection, standingFloat } from './shiftRules';

/**
 * TM-2258 ("fondo-corregir", spec rule 2): the float that stands is a resolution's; else the
 * latest correction with no flags (by `at`, then id as text); else the shift's own.
 */
const c = (cents: number) => cents as Centavos;

const shiftWith = (extra: Partial<Shift>): Shift =>
  ({
    id: 's1',
    location_id: 'loc',
    device_id: 'd1',
    business_date: '2026-12-01',
    opened_at: '2026-12-01T14:00:00-06:00',
    opened_by: 'marisol',
    opening_float: c(5000),
    ...extra,
  }) as Shift;

const fix = (id: string, at: string, cents: number, extra: Partial<FloatCorrection> = {}) =>
  ({
    id,
    at,
    by: 'marisol',
    opening_float: c(cents),
    reason: 'Error de captura',
    flags: [],
    ...extra,
  }) as FloatCorrection;

describe('standingFloat with corrections (TM-2258)', () => {
  it('is the shift float when nobody corrected it', () => {
    expect(standingFloat(shiftWith({}))).toBe(5000);
    expect(standingCorrection(shiftWith({}))).toBeNull();
    expect(standingFloat(shiftWith({ float_corrections: [] }))).toBe(5000);
  });

  it('is the correction when one stands, and 0 is a float', () => {
    const one = fix('a', '2026-12-01T14:05:00-06:00', 50000);
    expect(standingFloat(shiftWith({ float_corrections: [one] }))).toBe(50000);
    expect(standingCorrection(shiftWith({ float_corrections: [one] }))).toBe(one);
    const zero = fix('b', '2026-12-01T14:05:00-06:00', 0);
    expect(standingFloat(shiftWith({ float_corrections: [zero] }))).toBe(0);
  });

  it('takes the latest by instant (not by text), then the id as text', () => {
    // 14:10 -06:00 is 20:10 Z, later than 20:05 Z though its text sorts first
    const early = fix('z', '2026-12-01T20:05:00Z', 30000);
    const late = fix('a', '2026-12-01T14:10:00-06:00', 40000);
    expect(standingFloat(shiftWith({ float_corrections: [late, early] }))).toBe(40000);
    const sameA = fix('a', '2026-12-01T14:05:00-06:00', 10000);
    const sameB = fix('b', '2026-12-01T14:05:00-06:00', 20000);
    expect(standingFloat(shiftWith({ float_corrections: [sameB, sameA] }))).toBe(20000);
  });

  it('never takes a correction the server flagged', () => {
    const ok = fix('a', '2026-12-01T14:05:00-06:00', 50000);
    const flagged = fix('b', '2026-12-01T14:09:00-06:00', 999900, {
      flags: ['permission_missing'],
    });
    expect(standingFloat(shiftWith({ float_corrections: [ok, flagged] }))).toBe(50000);
    expect(standingFloat(shiftWith({ float_corrections: [flagged] }))).toBe(5000);
    expect(standingCorrection(shiftWith({ float_corrections: [flagged] }))).toBeNull();
  });

  // review round 2: read from the document, as the server's `float_fix.standing_correction`
  const closeAt = (at: string) =>
    ({
      at,
      by: 'beto',
      counted: [{ denomination: 5000, count: 1 }],
      counted_cash: c(5000),
      expected_cash: c(5000),
      difference: c(0),
    }) as ShiftClose;

  it('never takes a correction dated after the kept close, by instant', () => {
    const before = fix('a', '2026-12-01T14:05:00-06:00', 50000);
    // 20:10:50 Z is 14:10:50 -06:00: after the 14:10 close though its text sorts first
    const after = fix('b', '2026-12-01T20:10:50Z', 70000);
    const closed = shiftWith({
      status: 'closed',
      close: closeAt('2026-12-01T14:10:00-06:00'),
      float_corrections: [before, after],
    });
    expect(standingCorrection(closed)).toBe(before);
    expect(standingFloat(closed)).toBe(50000);
    const onlyAfter = { ...closed, float_corrections: [after] };
    expect(standingCorrection(onlyAfter)).toBeNull();
    expect(standingFloat(onlyAfter)).toBe(5000);
    // the close's own instant is not after it
    const atClose = fix('c', '2026-12-01T14:10:00-06:00', 60000);
    expect(standingFloat({ ...closed, float_corrections: [atClose] })).toBe(60000);
  });

  it('lets no correction stand under a close dated before the opening (unusable instant)', () => {
    // security review round 3, as the server's `float_fix.close_instant`: fail closed
    const one = fix('a', '2026-12-01T14:05:00-06:00', 50000);
    const reset = shiftWith({
      status: 'closed',
      close: closeAt('2026-12-01T13:00:00-06:00'),
      float_corrections: [one],
    });
    expect(standingCorrection(reset)).toBeNull();
    expect(standingFloat(reset)).toBe(5000);
  });

  it("lets a resolution win over any correction (the office's clearance)", () => {
    const shift = shiftWith({
      float_corrections: [fix('a', '2026-12-01T14:05:00-06:00', 50000)],
      resolution: {
        at: '2026-12-01T22:00:00-06:00',
        by: 'owner',
        opening_float: c(45000),
        counted_cash: null,
        reason: 'Revisado',
      },
    });
    expect(standingFloat(shift)).toBe(45000);
    expect(standingCorrection(shift)).toBeNull();
  });
});
