import { centavos, type FloatCorrection, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

// TM-2258 ("fondo-corregir"): a corrected opening float prints as the float that stands, with the
// line that says what it was, who corrected it and why, under "Fondo inicial".
const MARISOL = '00000000-0000-4000-8000-0000000000a7';
const { shift } = SAMPLE_SHIFT_REPORT;

const correction: FloatCorrection = {
  id: '00000000-0000-4000-8000-0000000000f1',
  at: '2026-12-01T08:05:00-06:00',
  by: MARISOL,
  opening_float: centavos(50000),
  reason: 'Error de captura',
  flags: [],
};

const corrected: ShiftReport = {
  ...SAMPLE_SHIFT_REPORT,
  opening_float: centavos(50000),
  float_correction: correction,
  float_corrected_from: centavos(5000),
  staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [MARISOL]: 'Marisol' },
  shift: { ...shift, opening_float: centavos(5000), float_corrections: [correction] },
};

const printed = (report: ShiftReport, columns = 48): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
      { columns, codePage: 'cp850' },
    ),
  ).join('\n');

describe('the corte prints a corrected opening float (TM-2258)', () => {
  it('prints the standing float and, under it, what it was, who corrected it and why', () => {
    const text = printed(corrected);
    expect(text).toMatch(/Fondo inicial\s+\$500\.00/);
    expect(text.replace(/\s+/g, ' ')).toContain(
      'Fondo corregido: $50.00 -> $500.00 · Marisol · Error de captura',
    );
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.startsWith('Fondo inicial'));
    expect(lines[at + 1]).toContain('Fondo corregido');
    expect(text).not.toContain('?');
  });

  it('wraps on 58 mm paper without losing a word', () => {
    const text = printed(corrected, 32).replace(/\s+/g, ' ');
    expect(text).toContain('Fondo corregido: $50.00 -> $500.00 · Marisol · Error de captura');
  });

  it('prints no line when no correction stands', () => {
    expect(printed(SAMPLE_SHIFT_REPORT)).not.toContain('Fondo corregido');
    expect(
      printed({ ...SAMPLE_SHIFT_REPORT, float_correction: null, float_corrected_from: null }),
    ).not.toContain('Fondo corregido');
  });
});
