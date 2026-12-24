import { describe, expect, it } from 'vitest';
import type { LossReport } from '@tamal/api-client';
import { lostGap, lostPeriod, lostRange, lostRows } from './losses';

describe('the days of Dinero perdido (#210)', () => {
  it.each([
    // a week that ends today starts in the month before
    ['2026-12-01', '2026-12-01', '2026-12-01', 'Diciembre, hasta hoy'],
    ['2026-12-20', '2026-12-24', '2026-12-01', 'Diciembre, hasta el 20'],
    ['2026-11-30', '2026-12-24', '2026-11-01', 'Noviembre'],
    ['2026-12-31', '2026-12-24', '2026-12-01', 'Diciembre, hasta hoy'],
    ['2026-12-31', '2026-12-31', '2026-12-01', 'Diciembre, hasta hoy'],
    ['2024-02-29', '2026-12-24', '2024-02-01', 'Febrero 2024'],
    ['2025-02-10', '2026-12-24', '2025-02-01', 'Febrero 2025, hasta el 10'],
  ])('chosen up to %s, on %s', (end, today, start, says) => {
    const range = lostRange(end, today);
    expect(range).toEqual({ start, end: end < today ? end : today });
    expect(lostPeriod(range, today)).toBe(says);
  });
});

const line = { ingredient_id: 'i', name: 'Suadero', base_unit: 'g', value: 100 };
const rise = {
  ...line,
  purchase_id: 'p',
  document_date: '2026-12-01',
  old_unit_cost: '0.185',
  new_unit_cost: '0.222',
  qty: '10000',
  counted_elsewhere_qty: '0',
};
const report = (over: object) =>
  ({
    total: 0,
    uncounted_location_ids: [],
    shortage: { value: 100, lines: [{ ...line, qty: '2000', times: 1 }] },
    waste: { value: 100, lines: [{ ...line, base_unit: 'pza', qty: '3', times: 2 }] },
    price_rises: { value: 100, lines: [rise, { ...rise, counted_elsewhere_qty: '1500' }] },
    ...over,
  }) as unknown as LossReport;

describe('what each line says', () => {
  it('says how much, how many times, and what is not added twice', () => {
    expect(lostRows(report({}), 'shortage')[0]?.says).toBe('2 kg en 1 conteo');
    expect(lostRows(report({}), 'waste')[0]?.says).toBe('3 pza en 2 mermas');
    expect(lostRows(report({}), 'price_rises').map((r) => r.says)).toEqual([
      '$37.00 más por kg, en 10 kg',
      '$37.00 más por kg, en 8.5 kg. De lo que compraste, 1.5 kg ya están en faltantes o merma. No se suman otra vez.',
    ]);
    expect(lostRows(report({ shortage: null }), 'shortage')).toEqual([]);
  });

  it('says which branch is not counted', () => {
    const places = [
      { id: 'a', name: 'Centro' },
      { id: 'b', name: 'Sur' },
    ];
    expect(lostGap(report({}), places)).toBeNull();
    expect(lostGap(report({ uncounted_location_ids: ['b'] }), places)).toBe(
      'Incompleto: falta contar en Sur.',
    );
    expect(lostGap(report({ uncounted_location_ids: ['a', 'b'] }), places)).toBe(
      'Incompleto: falta contar en 2 sucursales.',
    );
    // nobody counted: the invitation says it
    expect(lostGap(report({ total: null, uncounted_location_ids: ['a'] }), places)).toBeNull();
  });
});
