import { centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1824 (proposed, recommended default "revertido-no-se-entrega"): what a waiter handed over of a
 * payment reversed since prints on her hand-in line; the drawer gives it back, so it is no
 * "Por entregar".
 */
const printed = (more: Partial<ShiftReport>): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: { ...SAMPLE_SHIFT_REPORT, staff_names: { w1: 'Ana' }, ...more },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 32, codePage: 'cp850' },
    ),
  ).join('\n');

const hand = {
  staff_id: 'w1',
  count: 0,
  amount: centavos(0),
  tips: centavos(0),
  received: centavos(23000),
  pending: centavos(0),
};

describe('the corte prints cash handed over of a reverted payment (#1824)', () => {
  it('prints "De cobros revertidos" on her line, and no "Por entregar"', () => {
    const text = printed({ hand_ins: [{ ...hand, reverted: centavos(23000) }] });
    expect(text).toMatch(/De cobros revertidos +\$230\.00/);
    expect(text).not.toMatch(/Por entregar: Ana/);
  });

  it('prints nothing of it when there is none', () => {
    expect(printed({ hand_ins: [{ ...hand, reverted: centavos(0) }] })).not.toMatch(
      /De cobros revertidos/,
    );
  });
});
