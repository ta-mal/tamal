import { centavos, type DecimalString, type VoidsReport } from '@tamal/api-client';
import { SAMPLE_CONTEXT } from '@tamal/tickets/samples';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TodayGiven } from '../../../local/todayDiscounts';
import { TodayCases } from './TodayDiscounts';

/**
 * TM-2345 (proposed, recommended default; blind loop r176): "Ventas de hoy" says the discounts and
 * courtesies of the day in one closed line under "Cancelaciones", and one tap lists them with
 * the corte's component: who gave it, when, what, why, how much. It shows only where
 * "Cancelaciones" shows: a refused reading (no `reports.read`) leaves both out.
 */
const VOIDS: VoidsReport = {
  location_id: 'loc', start: '2026-12-28', end: '2026-12-28', count: 1,
  amount: centavos(4500), items_omitted: 0, staff_names: {}, items: [],
}; // prettier-ignore

const GIVEN: TodayGiven = {
  context: { ...SAMPLE_CONTEXT, reasons: { promo: 'Promoción', queja: 'Queja del cliente' } },
  report: {
    staff_names: { m1: 'Marisol' },
    discounts: centavos(10250),
    courtesies: centavos(8500),
    discount_items: [
      {
        order_id: 'o1', folio: 'A-0001', table_label: 'Mesa 1', line_id: null, name: null,
        kind: 'percent', percent: '10' as DecimalString, amount: centavos(1750),
        reason_code: 'promo', note: null, by: 'm1', authorized_by: null,
        at: '2026-12-29T01:05:00Z',
      },
    ],
    discount_items_omitted: 0,
    discount_reasons: [{ reason_code: 'promo', count: 1, amount: centavos(1750) }],
    courtesy_items: [
      {
        order_id: 'o2', folio: 'A-0002', table_label: 'Mesa 2', line_id: 'l1',
        name: 'Gringa de pastor', qty: '1' as DecimalString, amount: centavos(8500),
        reason_code: 'queja', note: null, by: 'm1', authorized_by: null,
        at: '2026-12-29T01:10:00Z',
      },
    ],
    courtesy_items_omitted: 0,
    courtesy_reasons: [{ reason_code: 'queja', count: 1, amount: centavos(8500) }],
  },
}; // prettier-ignore

const html = (voids: VoidsReport | null, given: TodayGiven | null) =>
  renderToStaticMarkup(
    <TodayCases voids={voids} given={given} reasons={{}} timeZone="America/Mexico_City" />,
  );
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the day discounts on Ventas de hoy (TM-2345)', () => {
  it('is one closed line under Cancelaciones with the count and the corte\u2019s total', () => {
    const markup = html(VOIDS, GIVEN);
    expect(text(markup)).toContain('Cancelaciones 1 $45.00');
    expect(text(markup)).toContain('Descuentos y cortesías 2 $102.50');
    expect(markup.indexOf('today-voids"')).toBeLessThan(markup.indexOf('today-discounts'));
    // the outer line is closed; the lists inside it are already open (one tap in all)
    expect(markup).not.toMatch(/data-testid="today-discounts"[^>]* open/);
    expect(markup).toMatch(/data-testid="corte-cases-discounts" open/);
  });

  it('lists who gave each one, when, what and why, with the amount', () => {
    const words = text(html(VOIDS, GIVEN));
    expect(words).toContain('Promoción');
    expect(words).toContain('Mesa 1');
    expect(words).toContain('Toda la cuenta');
    expect(words).toContain('$17.50');
    expect(words).toContain('1 Gringa de pastor · A-0002 Mesa 2 $85.00');
    expect(words).toContain('Queja del cliente');
    expect(words).toContain('Dio Marisol');
  });

  it('shows nothing where Cancelaciones is refused, and nothing on a day with none', () => {
    expect(html(null, GIVEN)).toBe('');
    const none = {
      ...GIVEN,
      report: { ...GIVEN.report, discount_reasons: [], courtesy_reasons: [] },
    };
    expect(html(VOIDS, none)).not.toContain('today-discounts');
    expect(html(VOIDS, null)).not.toContain('today-discounts');
  });
});
