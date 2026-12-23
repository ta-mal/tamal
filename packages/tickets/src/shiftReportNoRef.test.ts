import { type Centavos, centavos } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/** D21: card payments with no reference are listed on the corte, so a kept-cash slip shows. */
const printed = (cardsNoReference?: { count: number; amount: Centavos }): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: SAMPLE_SHIFT_REPORT,
        printedAt: '2026-12-01T23:30:00Z',
        context: { ...SAMPLE_CONTEXT, ...(cardsNoReference ? { cardsNoReference } : {}) },
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

describe('shiftReportTicket card payments with no reference (D21)', () => {
  it('prints the count and the amount in centavos worked out', () => {
    expect(printed({ count: 2, amount: centavos(35050) })).toMatch(
      /Tarjeta sin referencia \(2\)\s+\$350\.50/,
    );
  });

  it('prints nothing when every card payment has its reference', () => {
    expect(printed()).not.toContain('sin referencia');
    expect(printed({ count: 0, amount: centavos(0) })).not.toContain('sin referencia');
  });
});
