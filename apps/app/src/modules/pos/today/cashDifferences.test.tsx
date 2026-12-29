import type { Alert } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CashDifferencesList } from './CashDifferencesList';
import { cashDifferenceRows, cashDifferencesFor } from './cashDifferences';

const cash = (
  day: string,
  difference: number,
  note: string | null,
  name = 'Mariana',
  kind: Alert['kind'] = 'cash_difference',
): Alert =>
  ({
    id: `${day}-${name}-${String(difference)}`,
    kind,
    status: 'open',
    location_id: 'centro',
    subject_kind: 'shift',
    subject_id: 's',
    title_es: '',
    body_es: '',
    data: {
      shift_id: 's',
      business_date: day,
      closed_at: '2026-12-28T05:10:00Z',
      staff_id: 'st',
      staff_name: name,
      counted_cash: 100000,
      expected_cash: 100000 - difference,
      difference,
      note,
    },
  }) as unknown as Alert;

describe('Ventas de hoy: Diferencias de caja (#1998)', () => {
  it('keeps only the alerts of the business day the sales report answered', () => {
    const rows = cashDifferenceRows(
      [
        cash('2026-12-27', -5000, 'Cambio mal dado'),
        cash('2026-12-26', -9000, null, 'Beto'),
        cash('2026-12-27', 2500, null, 'Rosa'),
        cash('2026-12-27', -100, null, 'Otra', 'low_stock'),
      ],
      '2026-12-27',
    );
    expect(rows.map((r) => r.name)).toEqual(['Mariana', 'Rosa']);
  });

  it('shows each row as "Caja de Mariana · Falta $50.00 · Cambio mal dado"', () => {
    const html = renderToStaticMarkup(
      <CashDifferencesList
        rows={cashDifferenceRows(
          [cash('2026-12-27', -5000, 'Cambio mal dado'), cash('2026-12-27', 2500, null, 'Rosa')],
          '2026-12-27',
        )}
      />,
    );
    expect(html).toContain('Diferencias de caja');
    expect(html).toContain('Caja de Mariana · Falta $50.00 · Cambio mal dado');
    expect(html).toContain('Caja de Rosa · Sobra $25.00 · Sin motivo');
  });

  it('is hidden when there is none', () => {
    expect(renderToStaticMarkup(<CashDifferencesList rows={[]} />)).toBe('');
  });

  it('reads the alerts of the kind, and filters them by the day', async () => {
    const asked: unknown[] = [];
    const rows = await cashDifferencesFor(
      (query) => {
        asked.push(query);
        return Promise.resolve({
          items: [cash('2026-12-27', -5000, null), cash('2026-12-20', -5000, null, 'Vieja')],
        });
      },
      'centro',
      '2026-12-27',
    );
    expect(rows.map((r) => r.name)).toEqual(['Mariana']);
    expect(asked[0]).toMatchObject({ kind: 'cash_difference', location_id: 'centro' });
  });

  it('answers none, and never throws, when the read fails', async () => {
    const rows = await cashDifferencesFor(
      () => Promise.reject(new Error('sin red')),
      'centro',
      '2026-12-27',
    );
    expect(rows).toEqual([]);
  });
});
