/** The date and comparison rules of Finanzas (#1373, #2059) and Reportes (#2062). Pure. */
import {
  addDays,
  customError,
  dateMs,
  type DateRange,
  daysIn,
  isoDate,
  MAX_DAYS,
} from '../../ui/dates';

const DAY = 86_400_000;
export type Period = 'day' | 'week' | 'last-week' | 'month' | 'last-month' | 'year' | 'custom';

/**
 * Day: the business date. Week: its Monday to it. Month: the 1st to it. Year: 1 January to it.
 * The last week and the last month are whole
 * (chosen dates are `customRange`). `businessDate` is a plain date, "2026-12-19", in the
 * restaurant's zone (`useBusinessDate`).
 */
export function periodRange(period: Exclude<Period, 'custom'>, businessDate: string): DateRange {
  const end = dateMs(businessDate);
  const date = new Date(end);
  let start = end;
  if (period === 'last-week') {
    const sunday = end - (date.getUTCDay() || 7) * DAY;
    return { start: isoDate(sunday - 6 * DAY), end: isoDate(sunday) };
  }
  if (period === 'last-month') {
    const last = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 0);
    return { start: `${isoDate(last).slice(0, 8)}01`, end: isoDate(last) };
  }
  if (period === 'week') start = end - ((date.getUTCDay() + 6) % 7) * DAY;
  if (period === 'month') start = end - (date.getUTCDate() - 1) * DAY;
  if (period === 'year') start = Date.UTC(date.getUTCFullYear(), 0, 1);
  return { start: isoDate(start), end: isoDate(end) };
}

/** What the period is compared with. */
export type CompareMode = 'previous' | 'year' | 'custom';

const monday = (date: string): string =>
  addDays(date, -((new Date(dateMs(date)).getUTCDay() + 6) % 7));

export const customRange = (from: string, to: string, today: string): DateRange | null =>
  customError(from, to, today) === null ? { start: from, end: to } : null;

export const isFirst = (date: string): boolean => date.endsWith('-01');
const isLast = (date: string): boolean => isFirst(addDays(date, 1));
/** Months counted from year 0, to subtract one from another. */
export const monthOf = (date: string): number =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
/** How many calendar months it touches. */
const monthsIn = (r: DateRange): number => monthOf(r.end) - monthOf(r.start) + 1;
/** How many whole calendar months it is; 0 when it is not made of them. */
export const wholeMonths = (r: DateRange): number =>
  isFirst(r.start) && isLast(r.end) ? monthsIn(r) : 0;

/** The same date `n` months before; the last day of a month gives the last one of the other. */
export function monthsBefore(date: string, n: number): string {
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

const DAY_SHORT = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTH_SHORT = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
];
/** "lun" */
export const weekdayShort = (date: string): string =>
  DAY_SHORT[new Date(dateMs(date)).getUTCDay()] ?? '';
/** "dic" */
export const monthShort = (date: string): string => MONTH_SHORT[Number(date.slice(5, 7)) - 1] ?? '';
/** "14 dic" */
export const dayMonth = (date: string): string =>
  `${String(Number(date.slice(8)))} ${monthShort(date)}`;
