/** The pure rules of Finanzas (#1111): the period, and how figures and changes are said. */
import { formatCentavos } from '../../../strings';

export type Period = 'day' | 'week' | 'month';
export interface DateRange {
  start: string;
  end: string;
}
/** What the previous window is, so the screen can name it ("vs el sábado pasado"). */
export type PreviousKind = 'weekday' | 'week' | 'month' | 'before';
export type Direction = 'up' | 'down' | 'same';
/** good: better for the business; watch: look at it (amber, never the loss red); neutral. */
export type Tone = 'good' | 'watch' | 'neutral';
export interface MoneyChange {
  direction: Direction;
  tone: Tone;
  sign: '+' | '−' | '';
  /** Centavos, always >= 0. */
  amount: number;
}
export interface PointsChange {
  direction: Direction;
  tone: Tone;
  sign: '+' | '−' | '';
  /** Percent points with one decimal, as text. */
  points: string;
}

const DAY = 86_400_000;
const utc = (s: string): number => {
  const [y = 0, m = 1, d = 1] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * Day: the business date. Week: its Monday to it. Month: the 1st to it. `businessDate` is a plain
 * date, "2026-12-19" (see `FinanceSummary`, which works it out in the restaurant's zone).
 */
export function periodRange(period: Period, businessDate: string): DateRange {
  const end = utc(businessDate);
  const date = new Date(end);
  let start = end;
  if (period === 'week') start = end - ((date.getUTCDay() + 6) % 7) * DAY;
  if (period === 'month') start = end - (date.getUTCDate() - 1) * DAY;
  return { start: iso(start), end: iso(end) };
}

/**
 * The window the figures are compared to. The same rule as the API's `previous_range`, with the
 * same test table (`summary.test.ts` and `test_dashboard_rules.py`):
 * 1. one day: the same weekday one week before;
 * 2. from a Monday, up to 7 days: the same days one week before;
 * 3. from day 1, inside the month: the same day numbers of the month before, up to its end;
 * 4. anything else: the same number of days just before.
 */
export function previousWindow(range: DateRange): { range: DateRange; kind: PreviousKind } {
  const start = utc(range.start);
  const end = utc(range.end);
  const days = Math.round((end - start) / DAY) + 1;
  const week = 7 * DAY;
  if (days === 1)
    return { range: { start: iso(start - week), end: iso(end - week) }, kind: 'weekday' };
  if (new Date(start).getUTCDay() === 1 && days <= 7) {
    return { range: { start: iso(start - week), end: iso(end - week) }, kind: 'week' };
  }
  const s = new Date(start);
  const e = new Date(end);
  if (
    s.getUTCDate() === 1 &&
    s.getUTCMonth() === e.getUTCMonth() &&
    s.getUTCFullYear() === e.getUTCFullYear()
  ) {
    const lastDay = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), 0));
    const to = Math.min(e.getUTCDate(), lastDay.getUTCDate());
    return {
      range: {
        start: iso(Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), 1)),
        end: iso(Date.UTC(lastDay.getUTCFullYear(), lastDay.getUTCMonth(), to)),
      },
      kind: 'month',
    };
  }
  return { range: { start: iso(start - days * DAY), end: iso(start - DAY) }, kind: 'before' };
}

export const previousRange = (range: DateRange): DateRange => previousWindow(range).range;

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** "el sábado pasado", "la semana pasada", "el mes pasado", "el periodo anterior". */
export function previousName(range: DateRange): string {
  const { kind } = previousWindow(range);
  if (kind === 'weekday')
    return `el ${WEEKDAYS[new Date(utc(range.end)).getUTCDay()] ?? ''} pasado`;
  if (kind === 'week') return 'la semana pasada';
  if (kind === 'month') return 'el mes pasado';
  return 'el periodo anterior';
}

function toneOf(direction: Direction, upIsGood: boolean): Tone {
  if (direction === 'same') return 'neutral';
  return (direction === 'up') === upIsGood ? 'good' : 'watch';
}

/** Income lines (sales, profit): up is good. Cost lines (insumos): up is not. */
export function compareMoney(
  value: number,
  previous: number | null,
  kind: 'income' | 'cost',
): MoneyChange {
  if (previous === null) return { direction: 'same', tone: 'neutral', sign: '', amount: 0 };
  const diff = value - previous;
  const direction: Direction = diff > 0 ? 'up' : diff < 0 ? 'down' : 'same';
  return {
    direction,
    tone: toneOf(direction, kind === 'income'),
    sign: direction === 'up' ? '+' : direction === 'down' ? '−' : '',
    amount: Math.abs(diff),
  };
}

/** Margin in percent points (decimal strings of the API): the difference of the values as shown, at 1 decimal. */
export function comparePoints(value: string | null, previous: string | null): PointsChange {
  if (value === null || previous === null) {
    return { direction: 'same', tone: 'neutral', sign: '', points: '0.0' };
  }
  const tenths = Math.round(Number(value) * 10) - Math.round(Number(previous) * 10);
  const direction: Direction = tenths > 0 ? 'up' : tenths < 0 ? 'down' : 'same';
  return {
    direction,
    tone: toneOf(direction, true),
    sign: direction === 'up' ? '+' : direction === 'down' ? '−' : '',
    points: (Math.abs(tenths) / 10).toFixed(1),
  };
}

/** The hero says "Perdiste" when the profit is below zero, with the amount lost. */
export const isLoss = (netProfit: number): boolean => netProfit < 0;

/** An item of "Te faltan N cosas": the API's own sentence, and where it is recorded (if anywhere). */
export interface MissingItem {
  text: string;
  to: 'expenses' | null;
}
// Only "Falta la nómina ..." (the backend's sentence) is recorded in Finanzas › Gastos y nómina; the
// other sentences of the statement (imported sales, recount, margin) have nowhere to be recorded.
const RECORDED_IN_EXPENSES = /^Falta la nómina\b/;
export function missingItems(missing: readonly string[]): MissingItem[] {
  return missing.map((text) => ({ text, to: RECORDED_IN_EXPENSES.test(text) ? 'expenses' : null }));
}

/** The statement lines the "De cada $100" split reads (centavos). */
export interface SplitLines {
  net_sales: number;
  cost_of_goods: number;
  payroll: number;
  expenses: number;
  card_fees: number;
}
export interface Split {
  supplies: number;
  payroll: number;
  expenses: number;
  fees: number;
  /** Negative when the period lost money. */
  profit: number;
}

/**
 * Pesos out of every 100 sold, whole numbers that add up to exactly 100: each cost is rounded and
 * the profit line takes the rounding remainder. Rounding never turns a profit into a loss nor a
 * loss into a profit (the difference comes off the largest cost). Null without sales.
 */
export function splitOf100(l: SplitLines): Split | null {
  if (l.net_sales <= 0) return null;
  const of = (centavos: number) => Math.round((centavos * 100) / l.net_sales);
  const s = {
    supplies: of(l.cost_of_goods),
    payroll: of(l.payroll),
    expenses: of(l.expenses),
    fees: of(l.card_fees),
  };
  let profit = 100 - s.supplies - s.payroll - s.expenses - s.fees;
  const spent = l.cost_of_goods + l.payroll + l.expenses + l.card_fees;
  if (profit < 0 && spent <= l.net_sales) {
    const biggest = (Object.keys(s) as (keyof typeof s)[]).reduce((a, b) => (s[b] > s[a] ? b : a));
    s[biggest] += profit;
    profit = 0;
  } else if (profit >= 0 && spent > l.net_sales) {
    // a real loss always reads as a loss: take the 1 peso it needs from the largest cost
    const biggest = (Object.keys(s) as (keyof typeof s)[]).reduce((a, b) => (s[b] > s[a] ? b : a));
    s[biggest] += profit + 1;
    profit = -1;
  }
  return { ...s, profit };
}

export interface DayBar {
  date: string;
  /** Short weekday ("Lun", today "Hoy") on a week, or the day number every fifth day on a month. */
  label: string;
  /** Net profit of the day, centavos; may be negative. */
  profit: number;
  today: boolean;
}
const WEEKDAY_SHORT = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

/** One bar per day period of the statement, in date order. */
export function dayBars(
  periods: readonly { start: string; lines: { net_profit: number } }[],
  today: string,
  period: Period,
): DayBar[] {
  return [...periods]
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((p) => {
      const n = Number(p.start.slice(8));
      return {
        date: p.start,
        label:
          period === 'month'
            ? n === 1 || n % 5 === 0
              ? String(n)
              : ''
            : p.start === today
              ? 'Hoy'
              : (WEEKDAY_SHORT[new Date(utc(p.start)).getUTCDay()] ?? ''),
        profit: p.lines.net_profit,
        today: p.start === today,
      };
    });
}
export const sumProfit = (bars: readonly DayBar[]): number =>
  bars.reduce((sum, b) => sum + b.profit, 0);

/** Whole pesos ("$50,650"), so the figures read at a glance. */
export function pesos(centavos: number): string {
  return formatCentavos(Math.round(centavos / 100) * 100).replace(/\.00$/, '');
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
const dayText = (iso: string, withMonth: boolean): string => {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  const wd = DAY_SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? '';
  return `${wd} ${String(d)}${withMonth ? ` ${MONTH_SHORT[m - 1] ?? ''}` : ''}`;
};
/** "lun 14 – dom 20 dic"; one day alone "dom 20 dic"; across months each day says its month. */
export function rangeText(range: DateRange): string {
  if (range.start === range.end) return dayText(range.end, true);
  const sameMonth = range.start.slice(0, 7) === range.end.slice(0, 7);
  return `${dayText(range.start, !sameMonth)} – ${dayText(range.end, true)}`;
}

/** A part of the sales as a percent with one decimal ("35.5", "−12.3"); null without sales. */
export function percentOf(centavos: number, sales: number): string | null {
  if (sales <= 0) return null;
  return (Math.round((centavos * 1000) / sales) / 10).toFixed(1).replace('-', '−');
}

export type SalesPartKey = 'supplies' | 'payroll' | 'expenses' | 'fees' | 'profit' | 'loss';
export interface SalesSplit {
  loss: boolean;
  /** Where the sales went; a loss ends in what was lost instead of a profit. */
  parts: { key: SalesPartKey; centavos: number; pct: string }[];
}

/** "Cómo se reparten tus ventas" (#1354). Each part rounds on its own. Null without sales. */
export function salesSplit(l: SplitLines): SalesSplit | null {
  if (l.net_sales <= 0) return null;
  const left = l.net_sales - l.cost_of_goods - l.payroll - l.expenses - l.card_fees;
  const loss = left < 0;
  const parts: [SalesPartKey, number][] = [
    ['supplies', l.cost_of_goods],
    ['payroll', l.payroll],
    ['expenses', l.expenses],
    ['fees', l.card_fees],
    [loss ? 'loss' : 'profit', Math.abs(left)],
  ];
  return {
    loss,
    parts: parts.map(([key, centavos]) => ({
      key,
      centavos,
      pct: percentOf(centavos, l.net_sales) ?? '',
    })),
  };
}
