import { centavos, type ShiftClose, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

// #175 (proposed, "recontar-pin"): the corte prints the first count beside every recount, with
// who counted, who allowed it and when.
const MAYA = '00000000-0000-4000-8000-0000000000a3';
const TABLET = '00000000-0000-4000-8000-0000000000d1';
const { shift } = SAMPLE_SHIFT_REPORT;
if (shift.close == null) throw new Error('the sample shift is closed');
const first: ShiftClose = shift.close; // Beto, 17:10, $6,685.00
const recount = (time: string, counted: number, approver?: string): ShiftClose => ({
  ...first,
  at: `2026-12-01T${time}:00-06:00`,
  counted_cash: centavos(counted),
  difference: centavos(counted - first.expected_cash),
  note: null,
  recount_reason: 'Faltó contar un billete',
  ...(approver === undefined ? {} : { authorized_by: approver }),
});
const received = (close: ShiftClose) => ({ device_id: TABLET, received_at: close.at, close });

const printed = (report: ShiftReport): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({ report, printedAt: '2026-12-01T23:30:00Z', context: SAMPLE_CONTEXT }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

describe('the corte prints the first count beside the recount (#175)', () => {
  it('names who allowed an approved recount and when, beside the first count', () => {
    const again = recount('17:25', 670000, MAYA);
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      counted_cash: centavos(670000),
      difference: centavos(0),
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [MAYA]: 'Maya' },
      shift: { ...shift, recount: received(again), received: [received(first), received(again)] },
    });
    expect(text).toContain('CONTEOS DEL CAJÓN');
    expect(text).toMatch(/Primer conteo 17:10\s+\$6,685\.00/);
    expect(text).toMatch(/Nuevo conteo 17:25\s+\$6,700\.00/);
    expect(text).toContain('Contó Beto');
    expect(text).toContain('Autorizó Maya a las 17:25');
    expect(text).toContain('Por qué: Faltó contar un billete');
    expect(text).not.toContain('No cuenta');
  });

  it('says a recount with no PIN does not count while the shift is in review', () => {
    const bare = recount('17:30', 680000);
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      shift: { ...shift, flags: ['sync_conflict'], received: [received(first), received(bare)] },
    });
    expect(text).toMatch(/Primer conteo 17:10\s+\$6,685\.00/);
    expect(text).toMatch(/Nuevo conteo 17:30\s+\$6,800\.00/);
    expect(text).toContain('Sin PIN de gerente');
    expect(text).toContain('No cuenta: en revisión');
  });

  it('does not vouch for the manager of a recount that does not stand (review of #175)', () => {
    const held = recount('17:30', 680000, MAYA);
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [MAYA]: 'Maya' },
      shift: { ...shift, flags: ['sync_conflict'], received: [received(first), received(held)] },
    });
    expect(text).toContain('PIN de Maya sin confirmar');
    expect(text).not.toContain('Autorizó Maya');
    expect(text).toContain('No cuenta: en revisión');
  });

  it('does not vouch for the manager of a recount taken as the first close with a doubt (review of #175)', () => {
    const alone = recount('17:25', 670000, MAYA);
    for (const flag of ['identity_unverified', 'permission_missing'] as const) {
      const text = printed({
        ...SAMPLE_SHIFT_REPORT,
        counted_cash: centavos(670000),
        difference: centavos(0),
        staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [MAYA]: 'Maya' },
        shift: {
          ...shift,
          flags: [flag],
          close: alone,
          received: [received(first), received(alone)],
        },
      });
      expect(text).toContain('PIN de Maya sin confirmar');
      expect(text).not.toContain('Autorizó Maya');
    }
  });

  it('prints no such section when nobody counted again', () => {
    expect(printed(SAMPLE_SHIFT_REPORT)).not.toContain('CONTEOS DEL CAJÓN');
  });

  it('keeps the first count on the tablet whose own recount replaced the close', () => {
    const again = recount('17:25', 670000, MAYA);
    const text = printed({
      ...SAMPLE_SHIFT_REPORT,
      counted_cash: centavos(670000),
      difference: centavos(0),
      staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [MAYA]: 'Maya' },
      shift: { ...shift, close: again, received: [received(first)] },
    });
    expect(text).toMatch(/Primer conteo 17:10\s+\$6,685\.00/);
    expect(text).toContain('Autorizó Maya a las 17:25');
  });
});
