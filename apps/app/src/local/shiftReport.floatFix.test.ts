import { centavos, type FloatCorrection, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, LOCATION_ID, T0 } from './fixtures.testing';
import { localShiftReport } from './shiftReport';

// TM-2258 ("fondo-corregir", spec rule 7): the corte sums from the float that stands, so a float
// opened at $50.00 and corrected to $500.00, counted at $500.00, has no false Sobra; the report
// names the correction and the float as opened.
const SHIFT = id(701);
const MARISOL = id(301);

const fix = (n: number, cents: number, extra: Partial<FloatCorrection> = {}): FloatCorrection => ({
  id: id(1700 + n),
  at: '2026-12-13T14:05:00-06:00',
  by: MARISOL,
  opening_float: centavos(cents),
  reason: 'Error de captura',
  flags: [],
  ...extra,
});

const opened = {
  id: SHIFT,
  location_id: LOCATION_ID,
  device_id: id(900),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: MARISOL,
  opening_float: centavos(5000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
} as Shift;

const reportOf = (shift: Shift) =>
  localShiftReport({
    shift,
    shifts: [shift],
    orders: [],
    movements: [],
    names: { [MARISOL]: 'Marisol' },
    locationName: 'Centro',
  });

describe('the corte after the opening float was corrected (TM-2258)', () => {
  it('sums from the corrected float and names the correction', () => {
    const one = fix(1, 50000);
    const report = reportOf({ ...opened, float_corrections: [one] });
    expect(report.opening_float).toBe(50000);
    expect(report.expected_cash).toBe(50000);
    expect(report.float_correction).toEqual(one);
    expect(report.float_corrected_from).toBe(5000);
    expect(report.staff_names[MARISOL]).toBe('Marisol');
  });

  it('closed counting one $500 bill: no difference, no Sobra', () => {
    const one = fix(1, 50000);
    const closed: Shift = {
      ...opened,
      status: 'closed',
      float_corrections: [one],
      close: {
        at: '2026-12-13T20:00:00-06:00',
        by: MARISOL,
        counted: [{ denomination: centavos(50000), count: 1 }],
        counted_cash: centavos(50000),
        expected_cash: centavos(50000),
        difference: centavos(0),
        opening_float: centavos(50000),
      },
    };
    const report = reportOf(closed);
    expect(report.expected_cash).toBe(50000);
    expect(report.difference).toBe(0);
  });

  it('names no correction when none stands (none, or only a flagged one)', () => {
    for (const shift of [
      opened,
      { ...opened, float_corrections: [fix(2, 90000, { flags: ['permission_missing'] })] },
    ]) {
      const report = reportOf(shift);
      expect(report.opening_float).toBe(5000);
      expect(report.float_correction).toBeNull();
      expect(report.float_corrected_from).toBeNull();
    }
  });
});
