import type { Centavos, Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { S } from '../strings';
import { correctFloat, FLOAT_CORRECTIONS_MAX, mayCorrectFloat } from './shiftDocs';

/**
 * TM-2258 review: a resolution always wins over corrections (the office's clearance of the
 * float). Caja offers no "Corregir" then, and a correction is refused, as on a closed shift or
 * one at the limit.
 */
const c = (cents: number) => cents as Centavos;

const open = (extra: Partial<Shift> = {}): Shift => ({
  id: 's1',
  location_id: 'loc',
  device_id: 'd1',
  business_date: '2026-12-01',
  opened_at: '2026-12-01T14:00:00-06:00',
  opened_by: 'beto',
  opening_float: c(5000),
  status: 'open',
  close: null,
  updated_at: '2026-12-01T14:00:00-06:00',
  flags: [],
  ...extra,
});

const resolution = {
  at: '2026-12-01T15:00:00-06:00',
  by: 'office',
  opening_float: c(70000),
  counted_cash: null,
} as unknown as NonNullable<Shift['resolution']>;

const actor = { by: 'marisol', deviceId: 'd1', now: Date.parse('2026-12-01T20:10:00Z') };
const input = { openingFloat: 50000, reason: 'Error de captura' };

describe('who may correct the float (TM-2258)', () => {
  it('is offered on an open shift under the limit', () => {
    expect(mayCorrectFloat(open())).toBe(true);
    expect(correctFloat(open(), input, actor).float_corrections).toHaveLength(1);
  });

  it('is not offered, and is refused, once a resolution stands', () => {
    const cleared = open({ resolution });
    expect(mayCorrectFloat(cleared)).toBe(false);
    expect(() => correctFloat(cleared, input, actor)).toThrow(
      expect.objectContaining({ code: 'float_resolved' }),
    );
    expect(S.pos.errors.float_resolved).toMatch(/oficina/);
  });

  it('is not offered on a closed shift or one at the limit', () => {
    expect(mayCorrectFloat(open({ status: 'closed' }))).toBe(false);
    const fixes = Array.from({ length: FLOAT_CORRECTIONS_MAX }, (_, n) => ({
      id: `fix-${n}`,
      at: '2026-12-01T14:05:00-06:00',
      by: 'marisol',
      opening_float: c(50000),
      reason: 'Error de captura',
      flags: [],
    }));
    expect(mayCorrectFloat(open({ float_corrections: fixes }))).toBe(false);
    expect(mayCorrectFloat(open({ float_corrections: fixes.slice(1) }))).toBe(true);
  });
});
