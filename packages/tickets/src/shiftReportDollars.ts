import type { ShiftReport } from '@tamal/api-client';
import { row, rule, text, type TicketBlock } from '@tamal/escpos';
import { paper } from './strings';

/** US cents as printed: 4500 is "US$45.00". */
export function formatUsd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}US$${grouped}.${String(abs - whole * 100).padStart(2, '0')}`;
}

/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 section 6.2): "DÓLARES EN CAJA",
 * the dollars the drawer should hold, those counted and the difference ("Cuadra", "Falta
 * US$5.00", "Sobra US$5.00"), apart from the pesos. Nothing when the drawer took no dollars and
 * none were counted, so a restaurant that takes no dollars sees no change.
 */
export function dollarBlocks(report: ShiftReport): TicketBlock[] {
  const expected = report.expected_usd ?? 0;
  const counted = report.counted_usd ?? null;
  const difference = report.usd_difference ?? null;
  if (expected === 0 && counted === null && difference === null) return [];
  const blocks: TicketBlock[] = [
    rule(),
    text(paper.shift.usdDrawer, { bold: true }),
    row(paper.shift.usdExpected, formatUsd(expected)),
  ];
  if (counted !== null) blocks.push(row(paper.shift.usdCounted, formatUsd(counted)));
  if (difference !== null) {
    blocks.push(
      difference === 0
        ? text(paper.shift.usdEven, { bold: true })
        : row(
            difference < 0 ? paper.shift.usdShort : paper.shift.usdOver,
            formatUsd(Math.abs(difference)),
            { bold: true },
          ),
    );
  }
  return blocks;
}
