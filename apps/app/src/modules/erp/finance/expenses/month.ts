/**
 * The pure rules of Finanzas › Nómina and El mes (#1118, #2061): what counts in a month and which
 * weeks have no payroll. Amounts are integer centavos.
 */
import type { LocationRef, PayrollEntry, RecurringExpense } from '@tamal/api-client';
import type { DateRange } from '../summary';
import { addDays } from './payroll';

const MONTH_NAMES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const parts = (iso: string): [number, number] => {
  const [y = 0, m = 1] = iso.split('-').map(Number);
  return [y, m];
};
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export const monthStart = (date: string): string => `${date.slice(0, 7)}-01`;

export function monthEnd(date: string): string {
  const [y, m] = parts(date);
  return iso(Date.UTC(y, m, 0));
}

/** `start` is a 1st; `n` months later (or earlier, when negative). */
export function shiftMonth(start: string, n: number): string {
  const [y, m] = parts(start);
  return iso(Date.UTC(y, m - 1 + n, 1));
}

export function monthLabel(start: string): string {
  const [y, m] = parts(start);
  return `${MONTH_NAMES[m - 1] ?? ''} ${String(y)}`;
}

/** "diciembre", with its year when it is not this one. */
export function monthName(start: string, today: string): string {
  const [y, m] = parts(start);
  const name = (MONTH_NAMES[m - 1] ?? '').toLowerCase();
  return start.slice(0, 4) === today.slice(0, 4) ? name : `${name} de ${String(y)}`;
}

/** It has begun and has not ended. */
export const runsOn = (c: RecurringExpense, day: string): boolean =>
  c.starts_on <= day && (c.ends_on == null || c.ends_on >= day);

/** ISO weekday: 1 = Monday. */
export const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

/** The days of `range`, inside one month, that a monthly cost is charged to (`app.spread_over_days`). */
export function chargedDays(
  cost: Pick<RecurringExpense, 'proration' | 'starts_on' | 'ends_on'>,
  closed: readonly number[],
  range: DateRange,
): number {
  let days = 0;
  for (let d = range.start; d <= range.end; d = addDays(d, 1)) {
    if (d < cost.starts_on || (cost.ends_on != null && d > cost.ends_on)) continue;
    if (cost.proration === 'calendar_days' || !closed.includes(weekday(d))) days += 1;
  }
  return days;
}

const wholeMonth = (day: string): DateRange => ({ start: monthStart(day), end: monthEnd(day) });

/** The days a whole month is spread over. */
export const monthDays = (
  { proration }: Pick<RecurringExpense, 'proration'>,
  closed: readonly number[],
  day: string,
): number => chargedDays({ proration, starts_on: '', ends_on: null }, closed, wholeMonth(day));

/** The payroll of a month, the latest first: a period counts in the month it ends in, whole. */
export const payrollOf = (entries: readonly PayrollEntry[], month: string): PayrollEntry[] =>
  entries
    .filter((e) => monthStart(e.period_end) === month)
    .sort(
      (a, b) =>
        b.period_end.localeCompare(a.period_end) || b.period_start.localeCompare(a.period_start),
    );

/** The months to choose from, the latest first: from the oldest record to today's. */
export function payrollMonths(entries: readonly PayrollEntry[], today: string): string[] {
  const all = [today, ...entries.map((e) => e.period_end)].map(monthStart).sort();
  const months: string[] = [];
  for (let m = all.at(-1) ?? ''; m >= (all[0] ?? ''); m = shiftMonth(m, -1)) months.push(m);
  return months;
}

/** The ISO weekdays each branch does not open, by its id (`Location.closed_weekdays`). */
export type ClosedDays = ReadonlyMap<string, readonly number[]>;

/** Days of a week of a branch with no payroll. */
export interface Gap extends DateRange {
  place: LocationRef;
}

/**
 * The Monday-to-Sunday weeks that end in the month and lack payroll, the latest first. As the
 * server's "Falta la nómina": some open day up to today is in no period of the branch. The dates
 * are the days without one, because the API refuses a period that overlaps another.
 */
export function missingPayroll(
  places: readonly LocationRef[],
  entries: readonly PayrollEntry[],
  month: string,
  today: string,
  closed: ClosedDays,
): Gap[] {
  const gaps: Gap[] = [];
  const last = monthEnd(month);
  for (let end = addDays(month, 7 - weekday(month)); end <= last; end = addDays(end, 7)) {
    const start = addDays(end, -6);
    for (const place of places) {
      const free = (d: string) =>
        d >= start &&
        d <= end &&
        !entries.some(
          (e) => e.location_id === place.id && e.period_start <= d && e.period_end >= d,
        );
      let owed = start;
      while (owed <= end && !(free(owed) && !(closed.get(place.id) ?? []).includes(weekday(owed))))
        owed = addDays(owed, 1);
      if (owed > end || owed > today) continue;
      let [from, to] = [owed, owed];
      while (free(addDays(from, -1))) from = addDays(from, -1);
      while (free(addDays(to, 1))) to = addDays(to, 1);
      gaps.push({ place, start: from, end: to });
    }
  }
  return gaps.sort((a, b) => b.end.localeCompare(a.end));
}

interface OfCategory {
  category_id: string;
  amount: number;
}
export interface FixedRow {
  /** The category. */
  id: string;
  /** Its costs. */
  name: string;
  amount: number;
  /** What the ones still running at the end of the dates cost a month. */
  monthly: number;
  /** The days counted and those of the month; null when its costs count different ones. */
  days: [number, number] | null;
}

/**
 * The fixed costs inside `range` (one month, or its days so far), by category: what the income
 * statement says of the category (`said`) without the expenses recorded in it. The API gives no
 * figure per cost, so two costs of one category are one row.
 */
export function fixedOfMonth({
  said,
  expenses,
  costs,
  closed,
  range,
}: {
  said: readonly OfCategory[];
  expenses: readonly OfCategory[];
  costs: readonly RecurringExpense[];
  closed: ClosedDays;
  range: DateRange;
}): FixedRow[] {
  const running = costs.filter(
    (c) => c.starts_on <= range.end && (c.ends_on == null || c.ends_on >= range.start),
  );
  const sum = (rows: readonly OfCategory[], id: string) =>
    rows.reduce((total, r) => (r.category_id === id ? total + r.amount : total), 0);
  return [...new Set(running.map((c) => c.category_id))].flatMap((id) => {
    const own = running.filter((c) => c.category_id === id);
    const amount = sum(said, id) - sum(expenses, id);
    // an expense was recorded between the two reads
    if (amount < 0) throw new Error('the statement and the expenses are of different moments');
    if (amount === 0) return [];
    const counted = own.map((c) => {
      const days = closed.get(c.location_id) ?? [];
      return [chargedDays(c, days, range), monthDays(c, days, range.start)] as [number, number];
    });
    const [first] = counted;
    const alike =
      first !== undefined &&
      own.every((c) => c.period === 'monthly') &&
      counted.every((d) => d[0] === first[0] && d[1] === first[1]);
    return [
      {
        id,
        name: [...new Set(own.map((c) => c.name))].join(', '),
        amount,
        monthly: own
          .filter((c) => c.period === 'monthly' && runsOn(c, range.end))
          .reduce((total, c) => total + c.amount, 0),
        days: alike ? first : null,
      },
    ];
  });
}
