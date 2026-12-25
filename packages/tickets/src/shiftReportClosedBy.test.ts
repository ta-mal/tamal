import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

const ANA = '00000000-0000-4000-8000-0000000000a1';

const printed = (by?: string): string => {
  const { shift } = SAMPLE_SHIFT_REPORT;
  const report = {
    ...SAMPLE_SHIFT_REPORT,
    staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [ANA]: 'Ana' },
    shift: {
      ...shift,
      ...(shift.close == null ? {} : { close: { ...shift.close, by: by ?? shift.close.by } }),
    },
  };
  return ticketToText(
    composeTicket(
      shiftReportTicket({
        report,
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');
};

describe('who closed the corte (#1510)', () => {
  it('prints "Cerró" and the name when another person than who opened it closed it', () => {
    expect(printed(ANA)).toMatch(/Cerró\s+Ana/);
  });

  it('prints no such line when the cashier closed their own corte', () => {
    expect(printed()).not.toContain('Cerró');
  });
});
