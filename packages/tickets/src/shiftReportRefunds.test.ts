import { centavos, type DishRefund, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1679 (proposed, recommended default "devolver-platillo"): the dishes refunded on closed bills
 * are printed under "Devoluciones": the total, one line per refund with its folio, method, amount
 * and the tip given back, and "revisar" when it went over.
 */
const printed = (more: Partial<ShiftReport>): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 32, codePage: 'cp850' },
    ),
  ).join('\n');

const ROW: DishRefund = {
  order_id: 'o1',
  folio: 'D-0001',
  event_id: 'e1',
  payment_id: 'p1',
  method: 'card',
  amount: centavos(3000),
  tip: centavos(0),
  at: '2026-12-01T22:00:00Z',
  over: false,
};

describe('dish refunds on the printed corte (#1679)', () => {
  it('prints the total and a line per refund with its folio, method and amount', () => {
    const text = printed({
      dish_refunds: centavos(3000 + 1500),
      dish_refund_tips: centavos(750),
      dish_refund_items: [
        ROW,
        { ...ROW, folio: 'D-0002', method: 'cash', amount: centavos(1500), tip: centavos(750) },
      ],
    });
    expect(text).toMatch(/Devoluciones\s+\$45\.00/);
    expect(text).toMatch(/D-0001 Tarjeta\s+\$30\.00/);
    expect(text).toMatch(/D-0002 Efectivo\s+\$15\.00/);
    expect(text).toMatch(/Propina devuelta\s+\$7\.50/);
    expect(text).not.toContain('revisar');
  });

  it('says "revisar" for a refund that went over, and counts the rows left out', () => {
    const text = printed({
      dish_refunds: centavos(3000),
      dish_refund_items: [{ ...ROW, over: true }],
      dish_refund_items_omitted: 2,
    });
    expect(text).toContain('revisar');
    expect(text).toContain('Y 2 más sin listar');
  });

  // #1689 (proposed): a refund the server could not prove a manager allowed (the PIN did not
  // check for its money, or nobody with pos.void) reads as clean no longer.
  it('says "revisar" for a refund no manager’s PIN was proven for', () => {
    const text = printed({
      dish_refunds: centavos(3000),
      dish_refund_items: [{ ...ROW, method: 'cash', unverified: true }],
    });
    expect(text).toMatch(/D-0001 Efectivo\s+\$30\.00\n\s+revisar/);
  });

  it('prints nothing on a corte with none (or one from before v0.151.0)', () => {
    expect(printed({})).not.toContain('Devoluciones');
    expect(printed({ dish_refunds: centavos(0), dish_refund_items: [] })).not.toContain(
      'Devoluciones',
    );
  });
});
