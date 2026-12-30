/** The pure date rules of Finanzas (#1373, #2059): chosen dates, the compared period and the chart. */
import type { StatementPeriod } from '@tamal/api-client';
import {
  addDays,
  customError,
  dateMs,
  type DateRange,
  daysIn,
  isoDate,
  MAX_DAYS,
} from '../../../ui/dates';
import { dayMonth } from './summary';

export { addDays, customError, daysIn, MAX_DAYS, parseDay } from '../../../ui/dates';

/** What the period is compared with. */
export type CompareMode = 'previous' | 'year' | 'custom';

const monday = (date: string): string =>
  addDays(date, -((new Date(dateMs(date)).getUTCDay() + 6) % 7));

export const customRange = (from: string, to: string, today: string): DateRange | null =>
  customError(from, to, today) === null ? { start: from, end: to } : null;

const isFirst = (date: string): boolean => date.endsWith('-01');
const isLast = (date: string): boolean => isFirst(addDays(date, 1));
/** Months counted from year 0, to subtract one from another. */
const monthOf = (date: string): number => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
/** How many calendar months it touches. */
const monthsIn = (r: DateRange): number => monthOf(r.end) - monthOf(r.start) + 1;
/** How many whole calendar months it is; 0 when it is not made of them. */
export const wholeMonths = (r: DateRange): number =>
  isFirst(r.start) && isLast(r.end) ? monthsIn(r) : 0;

/** The same date `n` months before; the last day of a month gives the last one of the other. */
function monthsBefore(date: string, n: number): string {
  const last = isoDate(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - n, 0));
  const same = last.slice(0, 8) + date.slice(8);
  return isLast(date) || same > last ? last : same;
}

/**
 * The period before, or the same one a year before. From the 1st and longer than a week it goes by
 * date (1 to 20 December, 1 to 20 November); the rest goes back whole weeks, to the same weekdays.
 */
export function comparedRange(range: DateRange, mode: 'previous' | 'year'): DateRange {
  const days = daysIn(range);
  if (!isFirst(range.start) || days <= 7) {
    const weeks = Math.ceil(days / 7) * 7;
    const back = mode === 'year' ? Math.max(364, weeks) : weeks;
    return { start: addDays(range.start, -back), end: addDays(range.end, -back) };
  }
  const months = mode === 'year' ? 12 : monthsIn(range);
  const start = monthsBefore(range.start, months);
  const end = monthsBefore(range.end, months);
  // a 29 February inside can make 367 days, which the API refuses
  const last = addDays(start, MAX_DAYS - 1);
  return { start, end: end > last ? last : end };
}

/** The days of each period, when their difference has to be per day; null when it is by total. */
export type UnevenDays = readonly [now: number, before: number];
export function unevenDays(now: DateRange, before: DateRange): UnevenDays | null {
  const days = [daysIn(now), daysIn(before)] as const;
  const whole = wholeMonths(now);
  return days[0] === days[1] || (whole > 0 && whole === wholeMonths(before)) ? null : days;
}

/** `now` − `before` in whole pesos (as centavos), per day with `days`: integers, rounded once. */
export function difference(now: number, before: number, days: UnevenDays | null): number {
  const [a, b] = days ?? [1, 1];
  const top = now * b - before * a;
  const under = a * b * 100;
  const size = Math.abs(top);
  const rest = size % under;
  const whole = (size - rest) / under + (rest * 2 >= under ? 1 : 0);
  return whole === 0 ? 0 : Math.sign(top) * whole * 100;
}

/** "1 – 15 dic 2025", "1 ene – 20 dic 2026", "1 dic 2025 – 15 ene 2026". */
export function datesText({ start, end }: DateRange): string {
  const last = `${dayMonth(end)} ${end.slice(0, 4)}`;
  if (start === end) return last;
  if (start.slice(0, 4) !== end.slice(0, 4)) {
    return `${dayMonth(start)} ${start.slice(0, 4)} – ${last}`;
  }
  const first =
    start.slice(0, 7) === end.slice(0, 7) ? String(Number(start.slice(8))) : dayMonth(start);
  return `${first} – ${last}`;
}

export type ChartUnit = 'day' | 'week' | 'month';
/** Never more than 14 points, so each one can be tapped on a phone; the API's weeks are Mondays'. */
export function chartUnit(range: DateRange): ChartUnit {
  if (daysIn(range) <= 14) return 'day';
  const weeks = Math.ceil(daysIn({ start: monday(range.start), end: range.end }) / 7);
  return weeks <= 14 ? 'week' : 'month';
}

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
