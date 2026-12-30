/** The compared period of Finanzas (#2059): its line in the chart, and what it lacks. */
import type { StatementPeriod } from '@tamal/api-client';
import { addDays, type DateRange } from '../../../ui/dates';
import { type ChartUnit, isFirst, monthOf } from '../periods';

export { addDays, customError, daysIn, MAX_DAYS, parseDay } from '../../../ui/dates';
export * from '../periods';

interface DayLines {
  start: string;
  lines: { net_sales: number };
}
/** What a point of the chart is compared with, and the days it adds up. */
export interface ComparedPoint extends DateRange {
  sales: number;
}

/**
 * The compared sales for each point of the chart, from the compared period day by day. A day goes
 * on the one in the same place of the period; when both start on the 1st and the points are
 * months, a month goes on a month. Null where no compared day falls.
 */
export function comparedPoints(
  periods: readonly DateRange[],
  unit: ChartUnit,
  before: readonly DayLines[],
): (ComparedPoint | null)[] {
  const from = periods[0]?.start;
  const first = before[0]?.start;
  const points: (ComparedPoint | null)[] = periods.map(() => null);
  if (from === undefined || first === undefined) return points;
  const byMonth = unit === 'month' && isFirst(from) && isFirst(first);
  before.forEach((day, place) => {
    const date = addDays(from, place);
    const i = byMonth
      ? monthOf(day.start) - monthOf(first)
      : periods.findIndex((p) => p.start <= date && date <= p.end);
    if (i < 0 || i >= periods.length) return;
    const point = points[i];
    points[i] = {
      start: point?.start ?? day.start,
      end: day.start,
      sales: (point?.sales ?? 0) + day.lines.net_sales,
    };
  });
  return points;
}

/** Why the compared period cannot be compared in full (#1374); null when it can. */
export type Gap = 'no-data' | 'no-sales' | 'no-costs' | 'part-costs';

/** How the API's sentence for imported days starts (`app.read_income_statement`). */
const IMPORTED = 'Sin costo de lo vendido';

/** With all of these at zero, nothing was recorded. */
const RECORDED = [
  'net_sales',
  'cost_of_goods',
  'waste_value',
  'inventory_shortage',
  'expenses',
  'payroll',
  'card_fees',
] as const;

/**
 * From a period's total. The contract has no flag for imported days, so their sentence says it,
 * and zero cost and fees tell all from part.
 * shortcut: the sentence's wording is the rule; upgrade when `quality` carries a flag.
 * shortcut: nothing recorded reads as no history: the API answers zeros for both, so a branch
 * closed for the whole period is "no-data" too; upgrade when it says since when there is data.
 */
export function comparisonGap(total: StatementPeriod): Gap | null {
  const { net_sales, cost_of_goods, card_fees } = total.lines;
  if (RECORDED.every((line) => total.lines[line] === 0)) return 'no-data';
  if (net_sales === 0) return 'no-sales';
  if (!(total.quality.missing_es ?? []).some((s) => s.startsWith(IMPORTED))) return null;
  return cost_of_goods === 0 && card_fees === 0 ? 'no-costs' : 'part-costs';
}

/** The gap of a comparison and whose it is: with costs missing on either side only the sales can
 *  be compared. A current period that has not sold yet is no gap. */
export function gapOf(
  now: StatementPeriod,
  before: StatementPeriod,
): { gap: Gap; side: 'now' | 'before' } | null {
  const theirs = comparisonGap(before);
  if (theirs !== null) return { gap: theirs, side: 'before' };
  const ours = comparisonGap(now);
  return ours === 'no-costs' || ours === 'part-costs' ? { gap: ours, side: 'now' } : null;
}
