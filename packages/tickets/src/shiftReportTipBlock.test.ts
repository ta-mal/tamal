import { centavos, type ShiftReport } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';
import { shiftReportTicket } from './index';

/**
 * TM-2298 (proposed, recommended default (blind loop r160)): the corte's tip block adds up. Under
 * "Propinas" it says the cash tips the waiters kept, then "Pagadas a meseros" and "Por pagar a
 * meseros"; what is left of the total (a counter sale's cash tip in the drawer, a payout of
 * another shift's tips) prints as "Otras", so the lines under it always make the total.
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

/** The tip block: from "Propinas" to the last line indented under it. */
function block(text: string): string[] {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith('Propinas'));
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => !l.startsWith('   '));
  return [lines[start] ?? '', ...rest.slice(0, end === -1 ? rest.length : end)];
}

/** Every amount on the lines under the total, summed in centavos. */
function underTotal(lines: string[]): number {
  return lines
    .slice(1)
    .map((l) => /(-?)\$([\d,]+)\.(\d{2})\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .reduce(
      (sum, m) =>
        sum + (m[1] === '-' ? -1 : 1) * Number(`${(m[2] ?? '').replaceAll(',', '')}${m[3] ?? ''}`),
      0,
    );
}

describe('the tip block adds up (TM-2298)', () => {
  it('round 160: $42.50 = $17.00 kept + $0.00 paid + $25.50 owed', () => {
    const lines = block(
      printed({
        tips: centavos(4250),
        tips_kept_by_waiters: centavos(1700),
        tips_paid_to_waiters: centavos(0),
        tips_owed_to_waiters: centavos(2550),
      }),
    );
    const text = lines.join('\n');
    expect(lines[0]).toMatch(/^Propinas\s+\$42\.50$/);
    expect(text).toMatch(/Propina en efectivo\s+\$17\.00\n\s+\(se la quedó el mesero\)\n/);
    expect(text).toMatch(/Pagadas a meseros\s+\$0\.00/);
    expect(text).toMatch(/Por pagar a meseros\s+\$25\.50/);
    expect(text).not.toContain('Otras');
    expect(underTotal(lines)).toBe(4250);
  });

  it('prints what is left as "Otras" with odd centavos, so the lines still make the total', () => {
    const lines = block(
      printed({
        tips: centavos(5151),
        tips_kept_by_waiters: centavos(1001),
        tips_paid_to_waiters: centavos(3683),
        tips_owed_to_waiters: centavos(333),
      }),
    );
    expect(lines.join('\n')).toMatch(/Otras\s+\$1\.34\n\s+\(caja u otro turno\)/);
    expect(underTotal(lines)).toBe(5151);
  });

  it('a payout of another shift prints "Otras" below zero', () => {
    const lines = block(
      printed({
        tips: centavos(0),
        tips_kept_by_waiters: centavos(0),
        tips_paid_to_waiters: centavos(2550),
        tips_owed_to_waiters: centavos(0),
      }),
    );
    expect(lines.join('\n')).toMatch(/Otras\s+-\$25\.50\n\s+\(caja u otro turno\)/);
    expect(underTotal(lines)).toBe(0);
  });

  it('prints the kept line alone when nothing is paid or owed, and nothing on a corte with none', () => {
    const kept = block(
      printed({
        tips: centavos(1700),
        tips_kept_by_waiters: centavos(1700),
        tips_paid_to_waiters: centavos(0),
        tips_owed_to_waiters: centavos(0),
      }),
    ).join('\n');
    expect(kept).toMatch(/Propina en efectivo\s+\$17\.00/);
    expect(kept).not.toContain('Otras');
    expect(kept).toMatch(/Pagadas a meseros\s+\$0\.00/);
    // a report from before TM-2298 has no kept line: the block is as before
    const old = printed({
      tips: centavos(2550),
      tips_kept_by_waiters: undefined,
      tips_paid_to_waiters: centavos(0),
      tips_owed_to_waiters: centavos(2550),
    });
    expect(old).not.toContain('se la');
    expect(old).not.toContain('Otras');
    expect(printed({ tips_kept_by_waiters: centavos(0) })).not.toContain('se la');
  });
});
