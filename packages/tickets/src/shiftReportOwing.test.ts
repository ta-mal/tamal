import { centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #2168 (proposed, recommended default; #1991): the corte lists the closed bills that still owe,
 * a take-out handed out with "Entregar sin cobrar" among them, so the manager sees what is left
 * to charge.
 */
const printed = (more: Partial<ShiftReport>): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

const LUCIA: Partial<ShiftReport> = {
  owing_orders: [
    {
      order_id: 'o-1',
      folio: 'D-0021',
      channel: 'takeout',
      table_label: null,
      name: 'Lucía',
      closed_at: '2026-12-01T14:00:31-06:00',
      total: centavos(28000),
      paid: centavos(16000),
      due: centavos(12000),
      handed_out: true,
    },
    {
      order_id: 'o-2',
      folio: 'A-0007',
      channel: 'dine_in',
      table_label: '6',
      name: null,
      closed_at: '2026-12-01T14:10:00-06:00',
      total: centavos(13000),
      paid: centavos(4500),
      due: centavos(8500),
      handed_out: false,
    },
  ],
  owing_orders_count: 3,
  owing_orders_due: centavos(23000),
};

describe('the corte lists the closed bills that still owe (#2168)', () => {
  it('says how many and how much, each bill, and which bag went out unpaid', () => {
    const text = printed(LUCIA);
    expect(text).toContain('Cuentas cerradas con saldo: 3 · $230.00\n');
    expect(text).toMatch(/Para llevar · Lucía\s+\$120\.00/u);
    expect(text).toContain('   Cobrado $160.00 de $280.00\n   Entregada sin cobrar\n');
    expect(text).toMatch(/Mesa 6\s+\$85\.00\n {3}Cobrado \$45\.00 de \$130\.00\nY 1 más/u);
    expect(text).toContain('Y 1 más sin listar\nYa cuentan en la venta; falta cobrarlas.');
  });

  it('prints nothing when every closed bill is paid', () => {
    expect(printed({ owing_orders: [], owing_orders_count: 0 })).not.toContain(
      'Cuentas cerradas con saldo',
    );
  });
});
