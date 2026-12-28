import { type ChangeFix, centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * #1810 (proposed, recommended default "corregir-cambio"): the change corrections of the drawer
 * are printed under "Cambio corregido": the total, then per sale its folio and what it moved, who
 * recorded it and when, the change due and the change given, "autorizó" a manager when one did, and
 * "No cuenta" for one the server marked.
 */
const ANA = '00000000-0000-4000-8000-0000000000a1';
const LUIS = '00000000-0000-4000-8000-0000000000a2';

const printed = (more: Partial<ShiftReport>): string =>
  ticketToText(
    composeTicket(
      shiftReportTicket({
        report: {
          ...SAMPLE_SHIFT_REPORT,
          staff_names: { ...SAMPLE_SHIFT_REPORT.staff_names, [ANA]: 'Ana', [LUIS]: 'Luis' },
          ...more,
        },
        printedAt: '2026-12-01T23:30:00Z',
        context: SAMPLE_CONTEXT,
      }),
      { columns: 48, codePage: 'cp850' },
    ),
  ).join('\n');

const ROW: ChangeFix = {
  order_id: 'o1',
  folio: 'C-0001',
  event_id: 'e1',
  payment_id: 'p1',
  change: centavos(5500),
  change_given: centavos(500),
  difference: centavos(5000),
  by: ANA,
  at: '2026-12-01T14:05:00-06:00',
  counted: true,
};

describe('change corrections on the printed corte (#1810)', () => {
  it('prints the total and a line per correction with who, when, the change due and given', () => {
    const text = printed({
      change_fixed: centavos(5000 - 1000),
      change_fix_items: [
        ROW,
        {
          ...ROW,
          folio: 'C-0002',
          event_id: 'e2',
          change: centavos(1000),
          change_given: centavos(2000),
          difference: centavos(-1000),
          authorized_by: LUIS,
        },
      ],
    });
    expect(text).toMatch(/Cambio corregido\s+\+\$40\.00/);
    expect(text).toMatch(/C-0001\s+\+\$50\.00/);
    expect(text).toContain('Ana 14:05 · cambio $55.00, dio $5.00');
    expect(text).toMatch(/C-0002\s+-\$10\.00/);
    // on 48 columns the line wraps after the dot
    expect(text).toMatch(/Ana 14:05 · cambio \$10\.00, dio \$20\.00 ·\s+autorizó Luis/);
    expect(text).not.toContain('No cuenta');
  });

  it('says "No cuenta" for a correction the server marked, and counts the rows left out', () => {
    const text = printed({
      change_fixed: centavos(0),
      change_fix_items: [{ ...ROW, counted: false, difference: centavos(0) }],
      change_fix_items_omitted: 3,
    });
    expect(text).toContain('No cuenta: falta el PIN de un gerente');
    expect(text).not.toMatch(/C-0001\s+\+/);
    expect(text).toContain('Y 3 más sin listar');
  });

  it('prints nothing on a corte with none (or one from before v0.197.0)', () => {
    expect(printed({})).not.toContain('Cambio corregido');
    expect(printed({ change_fixed: centavos(0), change_fix_items: [] })).not.toContain(
      'Cambio corregido',
    );
  });
});
