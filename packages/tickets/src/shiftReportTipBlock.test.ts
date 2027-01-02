import { readFileSync } from 'node:fs';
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

/** The shared corte vectors, as the server works them out. */
const vectors = JSON.parse(
  readFileSync(new URL('../../api-contracts/vectors/shift_report.json', import.meta.url), 'utf8'),
) as { cases: { name: string; expected: ShiftReport }[] };

/** The tip block: from "Propinas" to the last line of its sum (before "Pagadas y revertidas"). */
function block(text: string): string[] {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith('Propinas'));
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => !l.startsWith('   ') || l.includes('Pagadas y revertidas'));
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
    expect(lines.join('\n')).toMatch(/Otras\s+\$1\.34\n\s+\(caja, devolución, etc\.\)$/m);
    expect(underTotal(lines)).toBe(5151);
  });

  it('a payout of another shift is taken off as "Fuera de este corte", not folded into "Otras"', () => {
    const lines = block(
      printed({
        tips: centavos(0),
        tips_kept_by_waiters: centavos(0),
        tips_paid_to_waiters: centavos(2550),
        tips_owed_to_waiters: centavos(0),
        tips_paid_outside: centavos(2550),
      }),
    );
    const text = lines.join('\n');
    expect(text).toMatch(/Fuera de este corte\s+-\$25\.50\n\s+\(otro turno o revertidas\)$/m);
    expect(text).not.toContain('Otras');
    expect(underTotal(lines)).toBe(0);
  });

  it('the shared vectors print no "Otras" for paid-then-reversed tips (skeptic review round 1)', () => {
    for (const name of ['drawer_tips_not_cash', 'drawer_tips_paid_then_reversed']) {
      const found = vectors.cases.find((c) => c.name === name);
      if (found === undefined) throw new Error(`No vector ${name}`);
      const lines = block(printed(found.expected));
      expect(underTotal(lines)).toBe(Number(found.expected.tips));
      expect(lines.join('\n')).toMatch(/Fuera de este corte\s+-\$/);
    }
  });

  it('a payout to the wrong waiter is "Pagadas sin propina", not outside (skeptic review round 2)', () => {
    const found = vectors.cases.find((c) => c.name === 'drawer_tips_owed');
    if (found === undefined) throw new Error('No vector drawer_tips_owed');
    const lines = block(printed(found.expected));
    const text = lines.join('\n');
    expect(text).toMatch(/Pagadas sin propina\s+-\$20\.00\n\s+\(revisa el pago a mesero\)$/m);
    expect(text).not.toContain('Fuera de este corte');
    expect(underTotal(lines)).toBe(Number(found.expected.tips));
  });

  it('a corte near the money cap still prints its tip block (skeptic review round 3)', () => {
    const most = centavos(Number.MAX_SAFE_INTEGER);
    const text = printed({
      tips: most,
      tips_kept_by_waiters: centavos(1),
      tips_paid_to_waiters: centavos(0),
      tips_owed_to_waiters: centavos(0),
      tips_paid_outside: most,
      tips_paid_unmatched: most,
    });
    const lines = block(text).join('\n');
    expect(lines).toContain('Pagadas sin propina');
    expect(lines).toMatch(/Otras\n\s+\$90,071,992,547,409\.91$/m);
  });

  it('a long, a second and a held payout are "Pagadas sin propina" (skeptic review round 2)', () => {
    const found = vectors.cases.find((c) => c.name === 'drawer_tips_payouts_unmatched');
    if (found === undefined) throw new Error('No vector drawer_tips_payouts_unmatched');
    const lines = block(printed(found.expected));
    expect(lines.join('\n')).toMatch(/Pagadas sin propina\s+-\$69\.90$/m);
    expect(lines.join('\n')).not.toContain('Fuera de este corte');
    expect(underTotal(lines)).toBe(Number(found.expected.tips));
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
      tips_paid_to_waiters: centavos(0),
      tips_owed_to_waiters: centavos(2550),
    });
    expect(old).not.toContain('se la');
    expect(old).not.toContain('Otras');
    expect(printed({ tips_kept_by_waiters: centavos(0) })).not.toContain('se la');
  });
});
