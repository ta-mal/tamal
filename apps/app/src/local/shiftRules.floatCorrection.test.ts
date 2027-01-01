import type { Centavos, FloatCorrection, Shift } from '@tamal/api-client';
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
