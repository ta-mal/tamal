import { centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1592 (proposed, recommended default "pagada-sin-ganar"): a tip paid to a waiter whose payment
 * was refunded or reversed is listed under "Propinas", by waiter and folio, so the manager sees it
 * and decides. Nothing is owed again and the payout stays in the cash out.
 */
const printed = (more: Partial<ShiftReport>): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, staff_names: { w1: 'Pedro' }, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 32, codePage: 'cp850' },
    ),
  ).join('\n');

const ROW = {
  order_id: 'o1',
  folio: 'A-0012',
  payment_id: 'p1',
  method: 'card' as const,
  tip: centavos(3683),
  staff_id: 'w1',
  payout_id: 'm1',
  reversed_at: '2026-12-01T22:00:00Z',
};

describe('tips paid and then reversed on the corte (#1592)', () => {
  it('prints the sum, each waiter and folio, and that the manager decides', () => {
    const text = printed({
      tips_paid_to_waiters: centavos(3683),
      tips_paid_reversed: centavos(3683),
      tips_paid_reversed_items: [ROW],
    });
    expect(text).toMatch(/Pagadas y revertidas\s+\$36\.83/);
    expect(text).toMatch(/Pedro A-0012\s+\$36\.83/);
    expect(text.replace(/\s+/g, ' ')).toContain(
      'Ya las tienen; decide el gerente si las devuelven.',
    );
  });

  it('names an unknown waiter "?" and counts the rows left out', () => {
    const text = printed({
      tips_paid_reversed: centavos(3683 + 100),
      tips_paid_reversed_items: [{ ...ROW, staff_id: 'nobody' }],
      tips_paid_reversed_omitted: 1,
    });
    expect(text).toMatch(/\? A-0012\s+\$36\.83/);
    expect(text).toContain('Y 1 más sin listar');
  });

  it('prints nothing on a corte with none (or one from before v0.136.0)', () => {
    expect(printed({})).not.toContain('revertidas');
    expect(printed({ tips_paid_reversed: centavos(0) })).not.toContain('revertidas');
  });
});
