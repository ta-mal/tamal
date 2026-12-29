import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { stampOnServer } from '../../../local/shiftDay';
import { PastRow } from './PastCortes';
import type { PastCorteRow } from './pastCorteRules';

const MX = { timezone: 'America/Mexico_City', business_day_cutoff: '05:00:00' };
// the server's "now": Monday 28 Dec, 1:00 p.m. in Mexico City
const NOW = Date.parse('2026-12-28T19:00:00Z');
const stamp = (iso: string) => stampOnServer(iso, MX, NOW);

const marisol: PastCorteRow = {
  id: 'a',
  cashier: 'Marisol',
  openedAt: '2026-12-28T15:59:00Z', // 9:59 a.m. today
  closedAt: '2026-12-28T16:01:00Z',
  expected: 116667,
  counted: 116700,
  difference: 33,
  note: null,
};

const row = (r: PastCorteRow) =>
  renderToStaticMarkup(<PastRow row={r} stamp={stamp} onOpen={() => undefined} />);

describe('a row of Cortes anteriores (#2000)', () => {
  it('says who, today with both times, the corte figures and what was over', () => {
    const html = row(marisol);
    expect(html).toContain('Marisol');
    expect(html).toContain(
      `Hoy · ${stamp(marisol.openedAt)?.time} a ${stamp(marisol.closedAt)?.time}`,
    );
    expect(html).toContain('Debía haber $1,166.67 · Contó $1,167.00');
    expect(html).toContain('Sobra $0.33');
    expect(html).toContain('<button');
  });

  it('names an earlier day, a shortfall, and the closer’s note', () => {
    const html = row({
      ...marisol,
      openedAt: '2026-12-26T21:00:00Z',
      closedAt: '2026-12-27T04:01:00Z', // sat 26, 10:01 p.m. in Mexico City
      counted: 116167,
      difference: -500,
      note: 'Faltó un billete de $5',
    });
    const closed = stamp('2026-12-27T04:01:00Z');
    expect(closed?.date).not.toBeNull();
    expect(html).toContain(`${closed?.date} · `);
    expect(html).toContain('Falta $5.00');
    expect(html).toContain('cash-past-diff-short');
    expect(html).toContain('Faltó un billete de $5');
  });

  it('a shift with no count standing says so and shows no difference', () => {
    const html = row({ ...marisol, counted: null, difference: null });
    expect(html).toContain('Sin conteo');
    expect(html).not.toContain('cash-past-diff');
  });
});
