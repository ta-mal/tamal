import { type CourtesyItem, centavos, decimal } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { shiftReportTicket } from './index';
import { SAMPLE_CONTEXT, SAMPLE_SHIFT_REPORT } from './samples';

/**
 * #1751 (proposed, recommended default "cortesia-cuantas"): the paper corte says how many units
 * each courtesy freed, as it does for a void and a remake ("A-0003 1 Gringa"): one of two Gringas
 * comped (#1744) reads 1, both read 2, a weighed dish its kilos.
 */
const printedAt = '2026-12-01T23:30:00Z';
const [found] = SAMPLE_SHIFT_REPORT.courtesy_items ?? [];
if (found === undefined) throw new Error('no sample courtesy');
const sample: CourtesyItem = found;

function printed(rows: { name: string; qty: string; amount: number }[]): string {
  const report = {
    ...SAMPLE_SHIFT_REPORT,
    courtesy_items: rows.map((r, i) => ({
      ...sample,
      line_id: `${sample.line_id.slice(0, -1)}${String(i)}`,
      name: r.name,
      qty: decimal(r.qty),
      amount: centavos(r.amount),
    })),
  };
  const ticket = shiftReportTicket({ report, printedAt, context: SAMPLE_CONTEXT });
  return ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
}

describe('the paper corte says how many units a courtesy freed (#1751)', () => {
  it('prints the units beside each dish: 1 of 2 Gringas, both of 2, kilos', () => {
    const out = printed([
      { name: 'Gringa', qty: '1', amount: 6500 },
      { name: 'Agua de horchata', qty: '2', amount: 7000 },
      { name: 'Arrachera', qty: '0.750', amount: 26250 },
    ]);
    expect(out).toMatch(/A-0003 1 Gringa +\$65\.00/);
    expect(out).toMatch(/A-0003 2 Agua de horchata +\$70\.00/);
    expect(out).toMatch(/A-0003 0\.75 Arrachera +\$262\.50/);
  });
});
