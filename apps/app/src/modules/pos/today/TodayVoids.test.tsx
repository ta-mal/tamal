import { centavos, type DecimalString, type VoidsReport } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TodayVoids } from './TodayVoids';

/**
 * #1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): "Ventas de hoy"
 * says the day's voids in one closed line with their count and sum in centavos, and one tap
 * opens each one as the server lists it: dish and table, who took it off, who allowed it, why.
 */
const ZONE = 'America/Mexico_City';
const REASONS = { error_captura: 'Se capturó mal' };

const DAY: VoidsReport = {
  location_id: 'loc', start: '2026-12-28', end: '2026-12-28', count: 2,
  amount: centavos(7500), items_omitted: 0,
  staff_names: { ana: 'Ana', marisol: 'Marisol' },
  items: [
    {
      order_id: 'o2', folio: 'A-0042', line_id: 'l1', name: 'Cerveza Corona',
      qty: '1' as DecimalString, amount: centavos(4500), reason_code: 'error_captura',
      note: null, was_prepared: false, by: 'ana', authorized_by: 'marisol',
      at: '2026-12-29T01:02:00Z', table_label: 'Mesa 2',
    },
    {
      order_id: 'o3', folio: 'A-0043', line_id: 'l2', name: 'Tostada', qty: '1' as DecimalString,
      amount: centavos(3000), reason_code: 'se_cayo', note: 'Se cayó\nal piso', was_prepared: true,
      by: 'nadie', authorized_by: null, at: '2026-12-29T01:30:00Z', table_label: null,
    },
  ],
}; // prettier-ignore

const html = (report: VoidsReport) =>
  renderToStaticMarkup(<TodayVoids report={report} reasons={REASONS} timeZone={ZONE} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the day voids on Ventas de hoy (#1970)', () => {
  it('is one closed line with the count and the sum', () => {
    const markup = html(DAY);
    expect(markup.match(/<details/g)).toHaveLength(1);
    expect(markup).not.toMatch(/<details[^>]* open/);
    expect(text(markup)).toContain('Cancelaciones 2 $75.00');
  });

  it('lists each void: dish and table, who took it off, who allowed it, when and why', () => {
    const words = text(html(DAY));
    expect(words).toContain('1 Cerveza Corona · Mesa 2 $45.00');
    expect(words).toContain('19:02 · Anuló Ana · Autorizó Marisol');
    expect(words).toContain('Se capturó mal · No se preparó');
    // no table: the folio; nobody to name: ?; no PIN: no "Autorizó"; an unknown reason as sent
    expect(words).toContain('1 Tostada · A-0043 $30.00');
    expect(words).toContain('19:30 · Anuló ?');
    expect(words).not.toContain('Anuló ? · Autorizó');
    expect(words).toContain('se_cayo · Ya estaba preparado (merma)');
    expect(words).toContain('Nota: Se cayó al piso');
  });

  // #1831 with #1970: a "Cambiar extras" that lowered the price is in the day's voids with the
  // corte's words for its reason, which no location's list has.
  it('names a change of extras as the corte does, not by its code', () => {
    const [first] = DAY.items;
    if (first === undefined) throw new Error('no void');
    const change = { ...first, reason_code: 'cambio_extras', note: 'sin aguacate' };
    const words = text(html({ ...DAY, count: 1, items: [change] }));
    expect(words).toContain('Cambió extras · No se preparó');
    expect(words).not.toContain('cambio_extras');
  });

  it('says how many the server left out, and nothing on a day with none', () => {
    expect(text(html({ ...DAY, count: 205, items_omitted: 203 }))).toContain('Y 203 más antes');
    expect(html({ ...DAY, count: 0, amount: centavos(0), items: [] })).toBe('');
  });
});
