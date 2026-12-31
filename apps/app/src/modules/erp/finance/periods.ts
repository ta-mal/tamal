/** The compared period of Finanzas (#2059): its line in the chart, and what it lacks. */
import type { StatementPeriod } from '@tamal/api-client';
import { addDays, type DateRange } from '../../../ui/dates';
import { type ChartUnit, isFirst, monthOf } from '../periods';
import { isMissingPayroll } from './summary';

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

/** Gaps that limit which figures can be compared. */
type BlockingGap = 'part-history' | 'no-data' | 'no-sales' | 'no-costs' | 'part-costs';
/** Missing payroll changes only the colour of the profit difference. */
export type Gap = BlockingGap | 'payroll';

export interface ComparisonGap {
  gap: Gap;
  side: 'now' | 'before' | 'both';
  /** The first day with data, with 'part-history'. */
  since?: string;
}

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
 * Nothing recorded reads as no history here; `gapOf` tells it from closed when the API says since
 * when there is data.
 */
export function comparisonGap(total: StatementPeriod): BlockingGap | null {
  const { net_sales, cost_of_goods, card_fees } = total.lines;
  if (RECORDED.every((line) => total.lines[line] === 0)) return 'no-data';
  if (net_sales === 0) return 'no-sales';
  if (!(total.quality.missing_es ?? []).some((s) => s.startsWith(IMPORTED))) return null;
  return cost_of_goods === 0 && card_fees === 0 ? 'no-costs' : 'part-costs';
}

/**
 * The first that applies, so there is one notice. A compared period that starts before `since` (the
 * first day with data, #2233) is not compared at all; inside the history, one that sold nothing was
 * closed: it compares with zero.
 * Missing costs on either side limit the comparison to sales. The current period can still
 * be compared without sales. If nothing blocks the comparison, report missing payroll for the
 * affected period or 'both' when neither period has complete payroll.
 */
export function gapOf(
  now: StatementPeriod,
  before: StatementPeriod,
  since: string | null = null,
  /** The compared dates as asked for. */
  { start, end }: DateRange = before,
): ComparisonGap | null {
  const sold = before.lines.net_sales !== 0;
  if (since !== null && start < since) {
    // sold before `since`: with every branch, by one that started earlier than the last
    return sold || end >= since
      ? { gap: 'part-history', side: 'before', since }
      : { gap: 'no-data', side: 'before' };
  }
  const theirs = since !== null && !sold ? null : comparisonGap(before);
  if (theirs !== null) return { gap: theirs, side: 'before' };
  const ours = comparisonGap(now);
  if (ours === 'no-costs' || ours === 'part-costs') return { gap: ours, side: 'now' };

  const missingNow = now.quality.missing_es?.some(isMissingPayroll);
  const missingBefore = before.quality.missing_es?.some(isMissingPayroll);
  if (missingNow) return { gap: 'payroll', side: missingBefore ? 'both' : 'now' };
  return missingBefore ? { gap: 'payroll', side: 'before' } : null;
}
