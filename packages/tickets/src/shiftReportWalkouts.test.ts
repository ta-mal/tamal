import { centavos, type ShiftReport, type Walkout } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { corteTieOut } from './shiftReportOpenOrders';
import { shiftReportTicket } from './index';

/**
 * #1994 (proposed, recommended default "fuga-gerente"): the bills a guest left without paying,
 * under "SE FUERON SIN PAGAR: N · $X", one line each with the table, folio, waiter, amount, what
 * was paid and who allowed it; none on a corte with none. The sales already leave them out.
 */
const ticketOf = (more: Partial<ShiftReport>) =>
  shiftReportTicket({
    report: { ...SAMPLE_SHIFT_REPORT, ...more },
    printedAt: '2026-12-01T23:30:00Z',
    context: SAMPLE_CONTEXT,
  });
/** Each text line of the ticket, before the paper wraps it. */
const printed = (more: Partial<ShiftReport>): string =>
  ticketOf(more)
    .blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n');
/** On 32-column paper, a long line wraps and nothing is cut. */
const paper32 = (more: Partial<ShiftReport>): string =>
  ticketToText(composeTicket(ticketOf(more), { columns: 32, codePage: 'cp850' })).join('\n');

const ANA = 'w1';
const MARISOL = 'm1';
const ROW: Walkout = {
  order_id: 'o1',
  folio: 'F-0001',
  event_id: 'e1',
  table_label: '1',
  waiter_id: ANA,
  authorized_by: MARISOL,
  at: '2026-12-01T22:00:00Z',
  amount: centavos(8000),
  paid: centavos(5000),
  note: null,
};
const names = { ...SAMPLE_SHIFT_REPORT.staff_names, [ANA]: 'Ana', [MARISOL]: 'Marisol' };

describe('walkouts on the corte (#1994)', () => {
  it('prints the count and amount, then a line per walkout', () => {
    const text = printed({
      staff_names: names,
      walkouts_count: 1,
      walkouts_amount: centavos(8000),
      walkout_items: [ROW],
    });
    expect(text).toContain('SE FUERON SIN PAGAR: 1 · $80.00');
    expect(text).toContain('Mesa 1 · F-0001 · Ana · $80.00 (cobrado $50.00) · autorizó Marisol');
    const onPaper = paper32({
      staff_names: names,
      walkouts_count: 1,
      walkouts_amount: centavos(8000),
      walkout_items: [ROW],
    });
    expect(onPaper).toContain('SE FUERON SIN PAGAR');
    expect(onPaper).toContain('Marisol');
    expect(onPaper.split('\n').every((line) => line.length <= 32)).toBe(true);
  });

  it('a whole walkout says no paid part; a note on its own line; rows left out', () => {
    const text = printed({
      staff_names: names,
      walkouts_count: 3,
      walkouts_amount: centavos(21000),
      walkout_items: [
        { ...ROW, table_label: null, paid: centavos(0), amount: centavos(13000), note: 'Corrió' },
      ],
      walkout_items_omitted: 2,
    });
    expect(text).toContain('SE FUERON SIN PAGAR: 3 · $210.00');
    expect(text).toContain('\nF-0001 · Ana · $130.00 · autorizó Marisol\n   Corrió');
    expect(text).not.toContain('cobrado');
    expect(text).toContain('+2 más');
  });

  it('prints nothing on a corte with none (or from before it)', () => {
    expect(printed({ walkouts_count: 0 })).not.toContain('SE FUERON SIN PAGAR');
    expect(printed({})).not.toContain('SE FUERON SIN PAGAR');
  });

  it('the CUADRE DE COBROS still meets: net sales already leave the walkout out', () => {
    // Mesa 1: $130.00 bill, $50.00 paid in cash, $80.00 walkout: the sale is $50.00
    const tie = corteTieOut({
      ...SAMPLE_SHIFT_REPORT,
      net_sales: centavos(5000),
      tips: centavos(0),
      paid_not_in_sales: centavos(0),
      paid_on_open_orders: centavos(0),
      sales_paid_elsewhere: centavos(0),
      dish_refunds: centavos(0),
      dish_refund_tips: centavos(0),
      by_method: [{ method: 'cash', count: 1, amount: centavos(5000), tips: centavos(0) }],
      walkouts_count: 1,
      walkouts_amount: centavos(8000),
      walkout_items: [ROW],
    });
    expect(tie.rest).toBe(0);
    expect(tie.total).toBe(5000);
  });
});
