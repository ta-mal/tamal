import { centavos, type DecimalString, type ShiftReport } from '@tamal/api-client';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from '@tamal/tickets/samples';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CorteCases } from './CorteCases';

/**
 * #1800 (proposed, recommended default "descuentos-en-corte"): the corte's discounts and courtesies
 * as two closed groups of "Para revisar", by reason with subtotals that add up to the totals, each
 * case with its bill and table, who gave it and when, and who allowed it (waiter loop round 44:
 * "Descuentos $90.00" said nothing about Marisol's staff meal on Mesa 1).
 */
const CONTEXT = {
  ...SAMPLE_CONTEXT,
  reasons: { staff_meal: 'Comida de personal', queja: 'Queja del cliente', cumple: 'Cumpleaños' },
};

const DAY: ShiftReport = {
  ...SAMPLE_SHIFT_REPORT,
  staff_names: { w1: 'Laura', m1: 'Marisol' },
  voids_count: 0,
  voids_amount: centavos(0),
  discounts: centavos(9000 + 2000 + 4500),
  courtesies: centavos(4500),
  discount_items: [
    {
      order_id: 'o1', folio: 'C-0003', table_label: 'Mesa 1', line_id: null, name: null,
      kind: 'percent', percent: '50' as DecimalString, amount: centavos(9000),
      reason_code: 'staff_meal', note: null, by: 'm1', authorized_by: null,
      at: '2026-12-02T01:05:00Z',
    },
    {
      order_id: 'o2', folio: 'C-0004', table_label: 'Mesa 2', line_id: 'l1', name: 'Gringa',
      kind: 'amount', percent: null, amount: centavos(2000), reason_code: 'queja',
      note: 'Llegó fría', by: 'w1', authorized_by: 'm1', at: '2026-12-02T01:10:00Z',
    },
  ],
  discount_reasons: [
    { reason_code: 'staff_meal', count: 1, amount: centavos(9000) },
    { reason_code: 'queja', count: 1, amount: centavos(2000) },
  ],
  courtesy_items: [
    {
      order_id: 'o2', folio: 'C-0004', table_label: 'Mesa 2', line_id: 'l2', name: 'Flan',
      qty: '1' as DecimalString, amount: centavos(4500), reason_code: 'cumple', note: null,
      by: 'w1', authorized_by: 'm1', at: '2026-12-02T01:12:00Z',
    },
  ],
  courtesy_reasons: [{ reason_code: 'cumple', count: 1, amount: centavos(4500) }],
}; // prettier-ignore

const html = (report: ShiftReport) =>
  renderToStaticMarkup(<CorteCases report={report} context={CONTEXT} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the discounts and courtesies above the corte (#1800)', () => {
  it('shows both closed, with the count and the total the corte prints', () => {
    const markup = html(DAY);
    expect(markup.match(/<details/g)).toHaveLength(2);
    expect(markup).not.toMatch(/<details[^>]* open/);
    expect(text(markup)).toContain('Descuentos 3 $155.00');
    expect(text(markup)).toContain('Cortesías 1 $45.00');
  });

  it('lists each by reason, the subtotals adding up to the total', () => {
    const shown = text(html(DAY));
    expect(shown).toContain('Comida de personal 1 $90.00');
    expect(shown).toContain('Queja del cliente 1 $20.00');
    expect(shown).toContain('Cortesías (ver abajo) 1 $45.00');
    expect(shown).toContain('Cumpleaños 1 $45.00');
    // under its reason: bill and table, the whole bill, the value, who gave it and when
    expect(shown).toMatch(
      /Comida de personal 1 \$90\.00 C-0003 Mesa 1 · Toda la cuenta \$90\.00 50% Dio Marisol 19:05/,
    );
    expect(shown).toContain(
      'C-0004 Mesa 2 · Gringa $20.00 Llegó fría Dio Laura 19:10 · Autorizó Marisol',
    );
    expect(shown).toContain('1 Flan · C-0004 Mesa 2 $45.00 Dio Laura 19:12 · Autorizó Marisol');
  });

  it('says how many it left out past the cap', () => {
    expect(text(html({ ...DAY, discount_items_omitted: 4 }))).toContain('Y 4 más sin listar');
  });

  it('shows no discount groups without them', () => {
    const none = {
      ...DAY,
      discount_items: [],
      discount_reasons: [],
      courtesy_items: [],
      courtesy_reasons: [],
    };
    expect(html(none)).toBe('');
  });
});
