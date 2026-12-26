/** The pure rules of Finanzas (#1111): the period, and how figures and changes are said. */
import { formatCentavos } from '../../../strings';

export type Period = 'day' | 'week' | 'month' | 'year' | 'custom';
/** The periods that end today and are named by it. */
export type ShortPeriod = 'day' | 'week' | 'month';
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
 * Day: the business date. Week: its Monday to it. Month: the 1st to it. Year: 1 January to it
 * (chosen dates are in `periods.ts`). `businessDate` is a plain
 * date, "2026-12-19" (see `FinanceSummary`, which works it out in the restaurant's zone).
 */
export function periodRange(period: Exclude<Period, 'custom'>, businessDate: string): DateRange {
  const end = utc(businessDate);
  const date = new Date(end);
  let start = end;
  if (period === 'week') start = end - ((date.getUTCDay() + 6) % 7) * DAY;
  if (period === 'month') start = end - (date.getUTCDate() - 1) * DAY;
  if (period === 'year') start = Date.UTC(date.getUTCFullYear(), 0, 1);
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

export const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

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

/** The hero has a loss's own words when the profit is below zero. */
export const isLoss = (netProfit: number): boolean => netProfit < 0;

/** An item of "Te faltan N cosas": the API's own sentence, and where it is recorded (if anywhere). */
export interface MissingItem {
  text: string;
  to: 'expenses' | null;
}
// Only the missing payroll and the purchases to capture as an expense (the backend's sentences) are
// recorded in Finanzas › Gastos y nómina; the statement's other sentences have nowhere to be recorded.
const RECORDED_IN_EXPENSES = /^Falta la nómina\b|de compras sin insumo no se restan/;
export function missingItems(missing: readonly string[]): MissingItem[] {
  return missing.map((text) => ({ text, to: RECORDED_IN_EXPENSES.test(text) ? 'expenses' : null }));
}

/** The statement lines the split of the sales reads (centavos). */
export interface SplitLines {
  net_sales: number;
  cost_of_goods: number;
  waste_value: number;
  inventory_shortage: number;
  payroll: number;
  expenses: number;
  card_fees: number;
}

export interface DayBar {
  date: string;
  /** Short weekday ("Lun", today "Hoy") on a week, or the day number every fifth day on a month. */
  label: string;
  /** Centavos; null for a day with no figure (it has not come yet). Profit may be negative. */
  sales: number | null;
  profit: number | null;
  today: boolean;
}
const WEEKDAY_SHORT = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

/**
 * One bar per day. A week always has 7 places, Monday (`start`) to Sunday; a month has the days of
 * the statement so far.
 */
export function dayBars(
  periods: readonly { start: string; lines: { net_sales: number; net_profit: number } }[],
  today: string,
  period: ShortPeriod,
  start: string,
): DayBar[] {
  const dates =
    period === 'week'
      ? Array.from({ length: 7 }, (_, i) => iso(utc(start) + i * DAY))
      : periods.map((p) => p.start).sort();
  return dates.map((date) => {
    const lines = date > today ? undefined : periods.find((p) => p.start === date)?.lines;
    const n = Number(date.slice(8));
    return {
      date,
      label:
        period === 'month'
          ? n === 1 || n % 5 === 0
            ? String(n)
            : ''
          : date === today
            ? 'Hoy'
            : (WEEKDAY_SHORT[new Date(utc(date)).getUTCDay()] ?? ''),
      sales: lines?.net_sales ?? null,
      profit: lines?.net_profit ?? null,
      today: date === today,
    };
  });
}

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
  const supplies = l.cost_of_goods + l.waste_value + l.inventory_shortage;
  const left = l.net_sales - supplies - l.payroll - l.expenses - l.card_fees;
  const loss = left < 0;
  const parts: [SalesPartKey, number][] = [
    ['supplies', supplies],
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
