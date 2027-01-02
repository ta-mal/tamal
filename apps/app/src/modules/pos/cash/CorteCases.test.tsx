import { centavos, type DecimalString, type ShiftReport } from '@tamal/api-client';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from '@tamal/tickets/samples';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CorteCases } from './CorteCases';

/**
 * #1686 (proposed, recommended default "corte-con-detalle"): above the corte, the voids, remakes
 * and reversed payments as closed groups with their count and sum; each opens to who did what,
 * who allowed it and when (waiter loop round 24).
 */
const CONTEXT = { ...SAMPLE_CONTEXT, reasons: { quality: 'Problema de calidad' } };

const DAY: ShiftReport = {
  ...SAMPLE_SHIFT_REPORT,
  staff_names: { w1: 'Ana', m1: 'Marisol', c1: 'Beto' },
  voids_count: 1,
  voids_amount: centavos(3000),
  void_items: [
    {
      order_id: 'o2', folio: 'D-0002', line_id: 'l2', name: 'Coca-Cola', qty: '1' as DecimalString,
      amount: centavos(3000), reason_code: 'quality', note: null, was_prepared: true, by: 'w1',
      authorized_by: 'm1', at: '2026-12-02T01:20:00Z',
    },
  ],
  remakes_count: 1,
  remakes_cost: centavos(1101),
  remake_items: [
    {
      order_id: 'o2', folio: 'D-0002', event_id: 'e1', line_id: 'l1', name: 'Quesadilla',
      qty: '1' as DecimalString, reason_code: 'mal_hecho', note: null, waste_cost: centavos(1101),
      by: 'w1', authorized_by: null, at: '2026-12-02T01:25:00Z',
    },
  ],
  reversed_payments_count: 1,
  reversed_payments_amount: centavos(15000),
  reversed_payments: [
    {
      order_id: 'o1', folio: 'D-0001', payment_id: 'p1', method: 'card', amount: centavos(15000),
      tip: centavos(2250), reason_code: 'charged_wrong', note: null, charged_by: 'c1', by: 'c1',
      authorized_by: 'm1', tip_paid_to: null, at: '2026-12-02T01:42:00Z',
    },
  ],
}; // prettier-ignore

const html = (report: ShiftReport) =>
  renderToStaticMarkup(<CorteCases report={report} context={CONTEXT} />);
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('the cases to review above the corte (#1686)', () => {
  it('shows each kind closed, with its count and its sum', () => {
    const markup = html(DAY);
    expect(markup).toContain('Para revisar');
    expect(markup.match(/<details/g)).toHaveLength(3);
    expect(markup).not.toMatch(/<details[^>]* open/);
    expect(text(markup)).toContain('Cancelaciones 1 $30.00');
    expect(text(markup)).toContain('Rehechos 1 costo $11.01');
    expect(text(markup)).toContain('Cobros revertidos 1 $150.00');
  });

  it('lists the dish, the reason, who took it off and who allowed it, and when', () => {
    const words = text(html(DAY));
    expect(words).toContain('1 Coca-Cola · D-0002 $30.00');
    // #1970: in the open order's words, "Anuló … · Autorizó …", then why and whether it was made
    expect(words).toContain('19:20 · Anuló Ana · Autorizó Marisol');
    expect(words).toContain('Problema de calidad · Ya estaba preparado (merma)');
    expect(words).not.toContain('Canceló');
    expect(words).toContain('Motivo: Salió mal');
    expect(words).toContain('Pidió Ana 19:25');
  });

  it('names the void by its table when the bill had one (#1970)', () => {
    const words = text(
      renderToStaticMarkup(
        <CorteCases report={DAY} context={CONTEXT} tables={{ o2: 'Mesa 2', o9: 'Mesa 9' }} />,
      ),
    );
    expect(words).toContain('1 Coca-Cola · Mesa 2 $30.00');
    expect(words).not.toContain('D-0002 $30.00');
  });

  it('says a quick void had no PIN, after who took it off (#2049)', () => {
    const [first] = DAY.void_items ?? [];
    if (first === undefined) throw new Error('no void');
    const quick: ShiftReport = {
      ...DAY,
      void_items: [{ ...first, was_prepared: false, authorized_by: null, quick: true }],
    };
    expect(text(html(quick))).toContain('Anuló Ana · sin PIN (menos de 90 s)');
    expect(text(html(DAY))).not.toContain('menos de 90 s');
  });

  it('says a void nobody allowed with no "Autorizó" and a person it cannot name as ?', () => {
    const one = DAY.void_items?.[0];
    if (one === undefined) throw new Error('no row');
    const words = text(
      html({
        ...DAY,
        void_items: [{ ...one, by: 'gone', authorized_by: null, was_prepared: false }],
      }),
    );
    expect(words).toContain('19:20 · Anuló ?');
    expect(words).not.toContain('Anuló ? · Autorizó');
    expect(words).toContain('Problema de calidad · No se preparó');
  });

  it('gives the reverted payment its own row: method, folio, amount, tip, reason, who, PIN', () => {
    const words = text(html(DAY));
    expect(words).toContain('Tarjeta · D-0001 $150.00');
    expect(words).toContain('Motivo: Se cobró mal · Propina $22.50');
    expect(words).toContain('Revirtió Beto 19:42 · Autorizó Marisol');
  });

  it('says a no-PIN undo had no manager and counts what the list left out', () => {
    const undo = DAY.reversed_payments?.[0];
    if (undo === undefined) throw new Error('no row');
    const words = text(
      html({
        ...DAY,
        reversed_payments_count: 52,
        reversed_payments: [{ ...undo, reason_code: 'undo_charge', authorized_by: null }],
        reversed_payments_omitted: 51,
      }),
    );
    expect(words).toContain('Cobro deshecho al momento');
    expect(words).toContain('Sin PIN de gerente');
    expect(words).toContain('Y 51 más sin listar');
  });

  it('shows only the kinds the shift had, and nothing on a shift with none', () => {
    const onlyVoids = html({ ...DAY, remakes_count: 0, reversed_payments_count: 0 });
    expect(onlyVoids.match(/<details/g)).toHaveLength(1);
    expect(html({ ...SAMPLE_SHIFT_REPORT, voids_count: 0 })).toBe('');
  });

  it('lists the dishes not on the menu (#1930) with quantity and amount, even with no other case', () => {
    const quiet = {
      ...SAMPLE_SHIFT_REPORT,
      voids_count: 0,
      off_menu_items: [
        { name: 'Quesadillas de flor', price: centavos(9500), qty: '3' as DecimalString, amount: centavos(28500) },
      ],
      off_menu_items_omitted: 2,
    }; // prettier-ignore
    const markup = html(quiet);
    expect(markup.match(/<details/g)).toHaveLength(1);
    const words = text(markup);
    expect(words).toContain('Fuera de menú');
    expect(words).toContain('3 x Quesadillas de flor');
    expect(words).toContain('$285.00');
    expect(words).toContain('Y 2 más sin listar');
  });
});
