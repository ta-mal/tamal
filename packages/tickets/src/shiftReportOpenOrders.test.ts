import { centavos, type OpenOrder, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1822 (proposed, recommended default "mesas-abiertas", waiter loop r50): the corte says which
 * tables are still open and what they owe, calls the cobros on them "a cuenta de mesas abiertas"
 * (never "de otros cortes"), takes the refunds off "Venta neta" and prints rows that add up to
 * what was charged.
 */
const printed = (more: Partial<ShiftReport>, columns = 48): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns, codePage: 'cp850' },
    ),
  ).join('\n');

const table = (label: string, total: number, paid: number, at: string): OpenOrder => ({
  order_id: `o-${label}`,
  folio: `R-${label}`,
  channel: 'dine_in',
  table_label: label.replace('Mesa ', ''),
  name: null,
  opened_at: at,
  total: centavos(total),
  paid: centavos(paid),
  due: centavos(total - paid),
});

/** Round 50: $175.00 + $85.00 cash, $45.00 + $75.00 card, $37.50 of tips, $85.00 given back. */
const ROUND_50: Partial<ShiftReport> = {
  net_sales: centavos(17500),
  tips: centavos(3750),
  orders_closed: 1,
  by_method: [
    { method: 'cash', count: 2, amount: centavos(26000), tips: centavos(2625) },
    { method: 'card', count: 2, amount: centavos(12000), tips: centavos(1125) },
  ],
  dish_refunds: centavos(8500),
  dish_refund_tips: centavos(0),
  paid_not_in_sales: centavos(20500),
  paid_on_open_orders: centavos(20500),
  sales_paid_elsewhere: centavos(0),
  open_orders: [
    table('Mesa 5', 57000, 20500, '2026-12-01T14:00:05-06:00'),
    table('Mesa 2', 13000, 0, '2026-12-01T14:00:06-06:00'),
    table('Mesa 3', 9000, 0, '2026-12-01T14:00:07-06:00'),
    table('Mesa 4', 4500, 0, '2026-12-01T14:00:08-06:00'),
  ],
  open_orders_count: 4,
  open_orders_due: centavos(63000),
};

describe('the corte of round 50 (#1822)', () => {
  it('says at the top which tables are open and what each still owes', () => {
    const text = printed(ROUND_50);
    expect(text).toContain('Mesas abiertas: 4 · $630.00 pendientes');
    expect(text).toMatch(/Mesa 5\s+\$365\.00/);
    expect(text).toContain('Cobrado $205.00 de $570.00');
    expect(text).toMatch(/Mesa 4\s+\$45\.00/);
    // before the sales
    expect(text.indexOf('Mesas abiertas')).toBeLessThan(text.indexOf('VENTAS'));
  });

  it('calls the cobros on Mesa 5 "a cuenta de mesas abiertas", never "de otros cortes"', () => {
    const text = printed(ROUND_50);
    expect(text).toMatch(/Cobros a cuenta de mesas abiertas\s+\$205\.00/);
    expect(text).not.toContain('otros cortes');
  });

  it('takes the refund off "Venta neta" and shows both parts', () => {
    const text = printed(ROUND_50);
    expect(text).toMatch(/Venta neta \(con IVA\)\s+\$90\.00/);
    expect(text).toMatch(/Ventas de cuentas cerradas\s+\$175\.00/);
    expect(text).toMatch(/ {3}Devoluciones\s+-\$85\.00/);
    // the tax line is of the closed bills, before the refund, and says so
    expect(text).toMatch(/IVA de cuentas cerradas\s+\$/);
    expect(text).not.toContain('IVA incluido');
  });

  it('prints rows that add up to what was charged: $90 + $205 + $37.50 = $332.50', () => {
    const text = printed(ROUND_50);
    const block = text.slice(text.indexOf('CUADRE DE COBROS'));
    expect(block).toMatch(/Venta neta \(con IVA\)\s+\$90\.00/);
    expect(block).toMatch(/Propinas\s+\$37\.50/);
    // $380.00 + $37.50 charged, less the $85.00 given back
    expect(block).toMatch(/Total cobrado neto\s+\$332\.50/);
    expect(block).not.toContain('Diferencia por revisar');
  });
});

describe('the corte with no open table and nothing to tie (#1822)', () => {
  it('prints no open tables, no cuadre and "Venta neta" as before', () => {
    const text = printed({ open_orders: [], open_orders_count: 0 });
    expect(text).not.toContain('Mesas abiertas');
    expect(text).not.toContain('CUADRE DE COBROS');
    expect(text).toMatch(/Venta neta \(con IVA\)\s+\$12,845\.00/);
    expect(text).toContain('IVA incluido');
  });
});

describe('cobros of a sale of another corte (#1822)', () => {
  it('keeps "de otros cortes" for them and adds them up with the rest', () => {
    // $128.45 sold here; $30.00 more taken for a bill sold in the shift before
    const text = printed({
      net_sales: centavos(12845),
      tips: centavos(0),
      by_method: [{ method: 'cash', count: 2, amount: centavos(15845), tips: centavos(0) }],
      paid_not_in_sales: centavos(3000),
      paid_on_open_orders: centavos(0),
    });
    expect(text).toMatch(/Cobros de ventas de otros cortes\s+\$30\.00/);
    expect(text).not.toContain('mesas abiertas');
    expect(text).toMatch(/Total cobrado neto\s+\$158\.45/);
  });

  it('subtracts a sale paid in another drawer and says what does not meet', () => {
    // $200.00 sold, $80.00 of it paid in another drawer, $150.00 here: $30.00 does not meet
    const text = printed({
      net_sales: centavos(20000),
      tips: centavos(0),
      by_method: [{ method: 'card', count: 1, amount: centavos(15000), tips: centavos(0) }],
      paid_not_in_sales: centavos(0),
      sales_paid_elsewhere: centavos(8000),
    });
    expect(text).toMatch(/Ventas cobradas en otro turno\s+-\$80\.00/);
    expect(text).toMatch(/Diferencia por revisar\s+\$30\.00/);
    expect(text).toMatch(/Total cobrado neto\s+\$150\.00/);
  });
});
