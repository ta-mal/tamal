/** The pure rules of Finanzas › Resumen (#1111): the period, and how a change is said. */

export type Period = 'day' | 'week' | 'month';
export interface DateRange {
  start: string;
  end: string;
}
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

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Day: today. Week: Monday to today. Month: the 1st to today. `today` is the person's local day. */
export function periodRange(period: Period, today: Date): DateRange {
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const start = new Date(end);
  if (period === 'week') start.setDate(end.getDate() - ((end.getDay() + 6) % 7));
  if (period === 'month') start.setDate(1);
  return { start: iso(start), end: iso(end) };
}

/** The same number of days, ending the day before `range` starts (what the API compares to). */
export function previousRange(range: DateRange): DateRange {
  const day = (s: string) => {
    const [y = 0, m = 1, d = 1] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  };
  const start = day(range.start);
  const days = Math.round((day(range.end).getTime() - start.getTime()) / 86_400_000) + 1;
  const prevEnd = new Date(start);
  prevEnd.setDate(start.getDate() - 1);
  const prevStart = new Date(start);
  prevStart.setDate(start.getDate() - days);
  return { start: iso(prevStart), end: iso(prevEnd) };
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

/** Margin: percent points (decimal strings of the API); a display difference, not money. */
export function comparePoints(value: string | null, previous: string | null): PointsChange {
  if (value === null || previous === null) {
    return { direction: 'same', tone: 'neutral', sign: '', points: '0.0' };
  }
  const diff = Math.round((Number(value) - Number(previous)) * 10) / 10;
  const direction: Direction = diff > 0 ? 'up' : diff < 0 ? 'down' : 'same';
  return {
    direction,
    tone: toneOf(direction, true),
    sign: direction === 'up' ? '+' : direction === 'down' ? '−' : '',
    points: Math.abs(diff).toFixed(1),
  };
}
