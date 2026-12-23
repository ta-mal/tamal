/** The pure date rules of Finanzas (#1373): chosen dates, the compared period and the chart's bars. */
import type { Dashboard, StatementPeriod } from '@tamal/api-client';
import { headers } from './statement';
import { type DateRange, type Period, previousName, previousRange } from './summary';

/** What the period is compared with; `previous` is the API's own rule. */
export type CompareMode = 'previous' | 'year' | 'other';
/** The most days one request answers (the API's limit). */
export const MAX_DAYS = 366;

const DAY = 86_400_000;
const ms = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const iso = (at: number): string => new Date(at).toISOString().slice(0, 10);
export const addDays = (date: string, n: number): string => iso(ms(date) + n * DAY);
export const daysIn = (r: DateRange): number => Math.round((ms(r.end) - ms(r.start)) / DAY) + 1;

/** A real "YYYY-MM-DD", or null. */
export function parseDay(raw: string): string | null {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? ms(raw) : Number.NaN;
  return !Number.isNaN(at) && iso(at) === raw ? raw : null;
}

export type CustomError = 'missing' | 'order' | 'future' | 'long';
export function customError(from: string, to: string, today: string): CustomError | null {
  if (parseDay(from) === null || parseDay(to) === null) return 'missing';
  if (from > to) return 'order';
  if (to > today) return 'future';
  return daysIn({ start: from, end: to }) > MAX_DAYS ? 'long' : null;
}
export const customRange = (from: string, to: string, today: string): DateRange | null =>
  customError(from, to, today) === null ? { start: from, end: to } : null;

/** The same date `years` away; 29 February becomes the 28th where there is none. */
function shiftYears(date: string, years: number): string {
  const same = `${String(Number(date.slice(0, 4)) + years).padStart(4, '0')}${date.slice(4)}`;
  return parseDay(same) ?? `${same.slice(0, 8)}28`;
}

/** A day and a week compare with the same weekdays of last year; the rest with the same dates. */
const byWeekday = (period: Period): boolean => period === 'day' || period === 'week';

/** The latest start of "Otras fechas" whose end is not in the future. */
export const latestOtherStart = (range: DateRange, today: string): string =>
  addDays(today, 1 - daysIn(range));

export function comparedRange(
  period: Period,
  range: DateRange,
  mode: CompareMode,
  otherStart = '',
): DateRange {
  if (mode === 'other') {
    return { start: otherStart, end: addDays(otherStart, daysIn(range) - 1) };
  }
  if (mode === 'previous') return previousRange(range);
  if (byWeekday(period)) {
    return { start: addDays(range.start, -364), end: addDays(range.end, -364) };
  }
  const start = shiftYears(range.start, -1);
  const end = shiftYears(range.end, -1);
  // a 29 February inside can make 367 days, which the API refuses
  const last = addDays(start, MAX_DAYS - 1);
  return { start, end: end > last ? last : end };
}

const MONTHS = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ');
const month = (date: string): string => MONTHS[Number(date.slice(5, 7)) - 1] ?? '';
const dayMonth = (date: string): string => `${String(Number(date.slice(8)))} ${month(date)}`;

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

export interface Comparison {
  mode: CompareMode;
  range: DateRange;
  /** As in "contra …": "la semana pasada", "2025", "1 – 15 dic 2024". */
  name: string;
  /** What a compared figure is called ("2025: $X"); null for the previous period ("antes $X"). */
  tag: string | null;
  /** The two column heads of the statement. */
  head: { current: string; previous: string };
}

export function comparison(
  period: Period,
  range: DateRange,
  mode: CompareMode,
  otherStart = '',
): Comparison {
  const compared = comparedRange(period, range, mode, otherStart);
  const short = period === 'day' || period === 'week' || period === 'month';
  if (mode === 'previous' && short) {
    return {
      mode,
      range: compared,
      name: previousName(range),
      tag: null,
      head: headers(period, range),
    };
  }
  // one year's name only when each period sits in one year, one after the other
  const year = Number(range.end.slice(0, 4));
  const oneYear =
    mode === 'year' &&
    range.start.startsWith(String(year)) &&
    compared.start.startsWith(String(year - 1)) &&
    compared.end.startsWith(String(year - 1));
  const name = oneYear ? String(year - 1) : datesText(compared);
  return {
    mode,
    range: compared,
    name,
    tag: mode === 'previous' ? null : name,
    head: { current: oneYear ? String(year) : datesText(range), previous: name },
  };
}

export type ChartUnit = 'day' | 'week' | 'month';
export function chartUnit(range: DateRange): ChartUnit {
  const days = daysIn(range);
  return days <= 31 ? 'day' : days <= 92 ? 'week' : 'month';
}

interface DayLines {
  start: string;
  lines: { net_sales: number; net_profit: number };
}
export interface CompareBar {
  /** The bar's first day. */
  date: string;
  label: string;
  sales: number;
  profit: number;
  /** Null without a compared period. */
  pastSales: number | null;
  pastProfit: number | null;
}

const monday = (date: string): string => addDays(date, -((new Date(ms(date)).getUTCDay() + 6) % 7));

/**
 * The chart's bars out of by-day statements: the days of the period added by day, week or month.
 * A compared day falls in the bar of "its" day of the period: the same date a year later, or the
 * same place counting from the start.
 */
export function compareBars({
  range,
  now,
  compared,
  before,
  mode,
  period,
  unit,
}: {
  range: DateRange;
  now: readonly DayLines[];
  compared?: DateRange | undefined;
  before?: readonly DayLines[] | undefined;
  mode: CompareMode;
  period: Period;
  unit: ChartUnit;
}): CompareBar[] {
  const keyOf = (date: string): string => {
    if (unit === 'month') return date.slice(0, 7);
    if (unit === 'day') return date;
    const first = monday(date);
    return first < range.start ? range.start : first;
  };
  const past = compared !== undefined && before !== undefined;
  const bars = new Map<string, CompareBar>();
  for (let date = range.start; date <= range.end; date = addDays(date, 1)) {
    const key = keyOf(date);
    if (bars.has(key)) continue;
    const label =
      unit === 'month' ? month(date).replace(/^./, (c) => c.toUpperCase()) : dayMonth(date);
    const zero = past ? 0 : null;
    bars.set(key, { date, label, sales: 0, profit: 0, pastSales: zero, pastProfit: zero });
  }
  for (const day of now) {
    const bar = bars.get(keyOf(day.start));
    if (!bar) continue;
    bar.sales += day.lines.net_sales;
    bar.profit += day.lines.net_profit;
  }
  if (!past) return [...bars.values()];
  const sameDates = mode === 'year' && !byWeekday(period);
  for (const day of before) {
    const at = sameDates
      ? shiftYears(day.start, 1)
      : addDays(range.start, daysIn({ start: compared.start, end: day.start }) - 1);
    const bar = bars.get(keyOf(at));
    if (!bar) continue;
    bar.pastSales = (bar.pastSales ?? 0) + day.lines.net_sales;
    bar.pastProfit = (bar.pastProfit ?? 0) + day.lines.net_profit;
  }
  return [...bars.values()];
}

/**
 * The dashboard only compares with the previous period: for any other, the compared range is asked
 * for too and its values are the previous ones, with the change said as the API's `change_pct`.
 */
export function withPrevious(now: Dashboard, past: Dashboard): Dashboard {
  const metric = <M extends Dashboard['net_sales'] | Dashboard['tickets']>(m: M, p: M): M => ({
    ...m,
    previous: p.value,
    change_pct: p.value === 0 ? null : (((m.value - p.value) * 100) / Math.abs(p.value)).toFixed(4),
  });
  return {
    ...now,
    net_sales: metric(now.net_sales, past.net_sales),
    net_profit: metric(now.net_profit, past.net_profit),
    tickets: metric(now.tickets, past.tickets),
    average_ticket: metric(now.average_ticket, past.average_ticket),
    gross_margin_pct: { ...now.gross_margin_pct, previous: past.gross_margin_pct.value },
  };
}

/** Why the compared period cannot be compared in full (#1374); null when it can. */
export type Gap = 'no-costs' | 'part-costs' | 'no-sales' | 'unknown';

/** How the API's sentence for imported days starts (`app.read_income_statement`). */
const IMPORTED = 'Sin costo de lo vendido';

/**
 * From the compared period's total; `unknown` when it could not be asked for. The contract has no
 * flag for imported days, so their sentence says it, and zero cost and fees tell all from part.
 * shortcut: the sentence's wording is the rule; upgrade when `quality` carries a flag.
 */
export function comparisonGap(total: StatementPeriod | null): Gap | null {
  if (total === null) return 'unknown';
  const { net_sales, cost_of_goods, card_fees } = total.lines;
  if (net_sales === 0) return 'no-sales';
  if (!(total.quality.missing_es ?? []).some((s) => s.startsWith(IMPORTED))) return null;
  return cost_of_goods === 0 && card_fees === 0 ? 'no-costs' : 'part-costs';
}
