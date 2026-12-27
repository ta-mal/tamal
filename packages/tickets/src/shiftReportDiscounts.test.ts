import { centavos, type DecimalString, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1800 (proposed, recommended default "descuentos-en-corte"): the paper corte lists each discount
 * and courtesy under its total, summed by reason first, with the bill and table, the value, who
 * gave it and when, and who allowed it (waiter loop round 44: "Descuentos $90.00" said nothing
 * about the staff meal Marisol gave Mesa 1).
 */
const NAMES = { w1: 'Laura', m1: 'Marisol' };
const CONTEXT = {
  ...SAMPLE_CONTEXT,
  reasons: { staff_meal: 'Comida de personal', queja: 'Queja del cliente', cumple: 'Cumpleaños' },
};

const printed = (more: Partial<ShiftReport>, detail?: boolean): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, staff_names: NAMES, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: CONTEXT,
        ...(detail === undefined ? {} : { detail }),
      }),
      { columns: 42, codePage: 'cp850' },
    ),
  ).join('\n');

const STAFF_MEAL = {
  order_id: 'o1',
  folio: 'C-0003',
  table_label: 'Mesa 1',
  line_id: null,
  name: null,
  kind: 'percent' as const,
  percent: '50' as DecimalString,
  amount: centavos(9000),
  reason_code: 'staff_meal',
  note: null,
  by: 'm1',
  authorized_by: null,
  at: '2026-12-02T01:05:00Z', // 19:05 in Mexico City
};

const COMPLAINT = {
  ...STAFF_MEAL,
  order_id: 'o2',
  folio: 'C-0004',
  table_label: null,
  line_id: 'l1',
  name: 'Gringa',
  kind: 'amount' as const,
  percent: null,
  amount: centavos(2000),
  reason_code: 'queja',
  by: 'w1',
  authorized_by: 'm1',
  at: '2026-12-02T01:10:00Z',
};

const COMPED = {
  order_id: 'o2',
  folio: 'C-0004',
  table_label: 'Mesa 2',
  line_id: 'l2',
  name: 'Flan',
  qty: '1' as DecimalString,
  amount: centavos(4500),
  reason_code: 'cumple',
  note: null,
  by: 'w1',
  authorized_by: 'm1',
  at: '2026-12-02T01:12:00Z',
};

const DAY: Partial<ShiftReport> = {
  discounts: centavos(9000 + 2000 + 4500),
  courtesies: centavos(4500),
  discount_items: [STAFF_MEAL, COMPLAINT],
  discount_reasons: [
    { reason_code: 'staff_meal', count: 1, amount: centavos(9000) },
    { reason_code: 'queja', count: 1, amount: centavos(2000) },
  ],
  courtesy_items: [COMPED],
  courtesy_reasons: [{ reason_code: 'cumple', count: 1, amount: centavos(4500) }],
};

describe('the paper corte lists each discount and courtesy (#1800)', () => {
  it('sums them by reason, the courtesies closing the discounts, then lists each one', () => {
    const text = printed(DAY);
    const from = text.indexOf('Descuentos');
    const lines = text.slice(from).split('\n').slice(0, 17);
    expect(lines).toEqual([
      'Descuentos                         $155.00',
      '  Comida de personal (1)            $90.00',
      '  Queja del cliente (1)             $20.00',
      '  Cortesías (1)                     $45.00',
      '   C-0003 Mesa 1 Toda la cuenta     $90.00',
      '      Motivo: Comida de personal · 50%',
      '      Dio Marisol 19:05',
      '   C-0004 Gringa                    $20.00',
      '      Motivo: Queja del cliente',
      '      Dio Laura 19:10',
      '      Autorizó Marisol',
      'Cortesías                           $45.00',
      '  Cumpleaños (1)                    $45.00',
      expect.stringMatching(/^ {3}C-0004 .*Flan +\$45\.00$/),
      '      Motivo: Cumpleaños',
      '      Dio Laura 19:12',
      '      Autorizó Marisol',
    ]);
  });

  it('the screen copy keeps the totals and leaves the rows to the screen', () => {
    const text = printed(DAY, false);
    expect(text).toContain('Descuentos                         $155.00');
    expect(text).not.toContain('Comida de personal');
    expect(text).not.toContain('Flan');
  });

  it('says how many it left out past the cap', () => {
    expect(printed({ ...DAY, discount_items_omitted: 3 })).toContain('Y 3 más sin listar');
  });

  it('prints a report from before v0.187.0 as it did (no lists)', () => {
    const old = printed({ discounts: centavos(9000) });
    expect(old).toContain('Descuentos                          $90.00');
    expect(old).not.toContain('Toda la cuenta');
  });
});
