import { centavos, type ShiftClose, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { recountedAlone, shiftReportTicket } from './index';

// TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): the closer who was
// the only manager with a PIN allowed her own recount; the corte says so by name.
const TABLET = '00000000-0000-4000-8000-0000000000d1';
const MAYA = '00000000-0000-4000-8000-0000000000a3';
const { shift } = SAMPLE_SHIFT_REPORT;
if (shift.close == null) throw new Error('the sample shift is closed');
const first: ShiftClose = shift.close; // Beto, 17:10, $6,685.00
const own: ShiftClose = {
  ...first,
  at: '2026-12-01T17:25:00-06:00',
  counted_cash: centavos(670000),
  difference: centavos(670000 - first.expected_cash),
  note: null,
  recount_reason: 'Faltó contar un billete',
  authorized_by: first.by,
};
const received = (close: ShiftClose) => ({ device_id: TABLET, received_at: close.at, close });
const report: ShiftReport = {
  ...SAMPLE_SHIFT_REPORT,
  counted_cash: centavos(670000),
  difference: centavos(0),
  shift: { ...shift, recount: received(own), received: [received(first), received(own)] },
};

const printed = (r: ShiftReport): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({ report: r, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

describe('a recount without a second manager (TM-2264)', () => {
  it('prints "Recontado sin segundo gerente" with her name, never "Autorizó"', () => {
    const text = printed(report);
    expect(text).toContain('Recontado sin segundo gerente · Beto');
    expect(text).not.toContain('Autorizó Beto');
    expect(text).toMatch(/Primer conteo 17:10\s+\$6,685\.00/);
  });

  it('is found in the shift for Alertas; another manager’s approval is not', () => {
    expect(recountedAlone(report.shift)).toEqual([own]);
    const byMaya = { ...own, authorized_by: MAYA };
    expect(
      recountedAlone({ ...shift, recount: received(byMaya), received: [received(first)] }),
    ).toEqual([]);
  });
});
