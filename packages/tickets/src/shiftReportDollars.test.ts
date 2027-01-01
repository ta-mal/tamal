import { type Centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { shiftReportTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';

/**
 * TM-2105 (proposed, design 08 section 6.2): the corte prints "DÓLARES EN CAJA" with the dollars
 * the drawer should hold, those counted and the difference, apart from the pesos; a corte that
 * took no dollars and counted none prints nothing new.
 */
function printed(report: ShiftReport): string {
  const ticket = shiftReportTicket({
    report,
    printedAt: '2026-12-01T23:30:00Z',
    context: SAMPLE_CONTEXT,
  });
  return ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
}

const usd = (n: number) => n as Centavos;

describe('the corte’s dollars', () => {
  it('prints nothing new when no dollars were taken or counted', () => {
    expect(printed(SAMPLE_SHIFT_REPORT)).not.toContain('DÓLARES EN CAJA');
  });

  it('prints expected, counted and "Falta US$5.00" in dollars', () => {
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      expected_usd: usd(4500),
      counted_usd: usd(4000),
      usd_difference: usd(-500),
    });
    expect(text).toContain('DÓLARES EN CAJA');
    expect(text).toMatch(/Dólares esperados\s+US\$45\.00/);
    expect(text).toMatch(/Dólares contados\s+US\$40\.00/);
    expect(text).toMatch(/Falta\s+US\$5\.00/);
  });

  it('says "Cuadra" and "Sobra US$5.00"', () => {
    const even = { ...SAMPLE_SHIFT_REPORT, expected_usd: usd(2000), counted_usd: usd(2000) };
    expect(printed({ ...even, usd_difference: usd(0) })).toMatch(/Cuadra/);
    expect(printed({ ...even, counted_usd: usd(2500), usd_difference: usd(500) })).toMatch(
      /Sobra\s+US\$5\.00/,
    );
  });

  it('a shift still open prints what is expected only', () => {
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      expected_usd: usd(2000),
      counted_usd: null,
      usd_difference: null,
    });
    expect(text).toMatch(/Dólares esperados\s+US\$20\.00/);
    expect(text).not.toContain('Dólares contados');
  });
});
