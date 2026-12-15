import { centavos } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #950 (proposed): a QR payment a device made is not money collected; the corte prints it apart,
 * "en revisión", with who entered it.
 */
const WAITER = '00000000-0000-0000-0000-00000000aaaa';
const printed = (report: typeof SAMPLE_SHIFT_REPORT): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

const IN_REVIEW = {
  ...SAMPLE_SHIFT_REPORT,
  staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [WAITER]: 'Pedro' },
  qr_in_review: [
    {
      order_id: '00000000-0000-0000-0000-00000000bbbb',
      folio: 'A-0007',
      payment_id: '00000000-0000-0000-0000-00000000cccc',
      amount: centavos(5000),
      tip: centavos(500),
      created_by: WAITER,
      created_at: '2026-12-01T14:00:00-06:00',
      device_id: '00000000-0000-0000-0000-00000000dddd',
    },
  ],
  qr_in_review_omitted: 2,
  qr_in_review_amount: centavos(9000),
};

describe('shiftReportTicket QR payments in review (#950)', () => {
  it('lists each one apart with its folio, amount and who entered it', () => {
    const text = printed(IN_REVIEW);
    expect(text).toMatch(/COBROS QR EN REVISIÓN/);
    expect(text).toMatch(/A-0007 +\$50\.00/);
    expect(text).toMatch(/Registró Pedro/);
    expect(text).toMatch(/Propina +\$5\.00/);
    expect(text).toMatch(/Y 2 más sin listar/);
    expect(text).toMatch(/Total en revisión +\$90\.00/);
    expect(text).toMatch(/No se cuentan como cobrados/);
  });

  it('prints the tips of every payment in review, listed or not (#954)', () => {
    const text = printed({ ...IN_REVIEW, qr_in_review_tips: centavos(1200) });
    expect(text).toMatch(/Propinas en revisión +\$12\.00/);
    expect(printed(IN_REVIEW)).not.toMatch(/Propinas en revisión/);
  });

  it('names a person the report cannot name with a question mark, never leaves it out', () => {
    const text = printed({ ...IN_REVIEW, staff_names: {} });
    expect(text).toMatch(/Registró \?/);
  });

  it('prints nothing about it when nothing is in review (also an older server)', () => {
    expect(printed(SAMPLE_SHIFT_REPORT)).not.toMatch(/REVISIÓN/);
    const empty = { ...SAMPLE_SHIFT_REPORT, qr_in_review: [], qr_in_review_amount: centavos(0) };
    expect(printed(empty)).not.toMatch(/REVISIÓN/);
  });
});
