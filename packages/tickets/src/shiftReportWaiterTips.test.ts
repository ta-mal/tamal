import { centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1632 (proposed, recommended default "como-tarjeta"): under "Propinas" the corte says what the
 * drawer paid out to waiters and what it still owes them, so the expected cash reads honestly.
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

describe('tips owed to and paid to waiters on the corte (#1632)', () => {
  it('prints both lines once either is owed or paid', () => {
    const text = printed({
      tips_owed_to_waiters: centavos(5790),
      tips_paid_to_waiters: centavos(0),
    });
    expect(text).toMatch(/Pagadas a meseros\s+\$0\.00/);
    expect(text).toMatch(/Por pagar a meseros\s+\$57\.90/);
    const paid = printed({
      tips_owed_to_waiters: centavos(0),
      tips_paid_to_waiters: centavos(5790),
    });
    expect(paid).toMatch(/Pagadas a meseros\s+\$57\.90/);
    expect(paid).toMatch(/Por pagar a meseros\s+\$0\.00/);
  });

  it('prints neither on a corte with none (or one from before v0.133.0)', () => {
    expect(printed({})).not.toContain('a meseros');
    expect(
      printed({ tips_owed_to_waiters: centavos(0), tips_paid_to_waiters: centavos(0) }),
    ).not.toContain('a meseros');
  });
});
