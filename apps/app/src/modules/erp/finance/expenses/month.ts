/**
 * The pure rules of Finanzas › Gastos y nómina › El mes (#1118): what is missing this month.
 * The API says only HOW MANY things are missing (`quality.missing_es`, sentences), not which; the
 * screen takes that count from it and works out the rows ("Falta") here from the same lists the
 * other two views read. Amounts are integer centavos.
 */
import type { LocationRef, PayrollEntry, RecurringExpense } from '@tamal/api-client';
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

export interface Week {
  start: string;
  end: string;
}

/** The Monday-to-Sunday weeks that touch the month and have already started on `today`. */
export function monthWeeks(month: string, today: string): Week[] {
  const first = monthStart(month);
  const last = monthEnd(month);
  const sinceMonday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weeks: Week[] = [];
  for (let start = addDays(first, -sinceMonday); start <= last && start <= today;) {
    weeks.push({ start, end: addDays(start, 6) });
    start = addDays(start, 7);
  }
  return weeks;
}

export interface PayrollCell {
  week: Week;
  /** The entry of exactly that week, for its amount. */
  entry: PayrollEntry | null;
  /** Another period that touches the week (a fortnight): said by its dates, not by its amount. */
  within: PayrollEntry | null;
  /** The server's rule: some day owed this week is in no entry of the branch. */
  missing: boolean;
}
export interface PayrollRow {
  place: LocationRef;
  cells: PayrollCell[];
}

/**
 * Branch x week, with the server's own rule for "Falta la nómina": a week is missing when any day
 * in [max(week start, month start), min(week end, today)] lies inside no entry of that branch.
 * shortcut: closed weekdays are not skipped (LocationRef has no closed_weekdays); upgrade when it does.
 */
export function missingPayroll(
  places: readonly LocationRef[],
  weeks: readonly Week[],
  entries: readonly PayrollEntry[],
  month: string,
  today: string,
): PayrollRow[] {
  const first = monthStart(month);
  return places.map((place) => {
    const own = entries.filter((e) => e.location_id === place.id);
    return {
      place,
      cells: weeks.map((week) => {
        const touching = own.filter(
          (e) => e.period_start <= week.end && e.period_end >= week.start,
        );
        const entry =
          touching.find((e) => e.period_start === week.start && e.period_end === week.end) ?? null;
        const end = week.end < monthEnd(month) ? week.end : monthEnd(month);
        const last = end < today ? end : today;
        let missing = false;
        for (let d = week.start > first ? week.start : first; d <= last; d = addDays(d, 1)) {
          if (!own.some((e) => e.period_start <= d && e.period_end >= d)) missing = true;
        }
        return { week, entry, within: entry === null ? (touching[0] ?? null) : null, missing };
      }),
    };
  });
}

/** Running some day of the month. */
export const activeIn = (c: RecurringExpense, month: string): boolean =>
  c.starts_on <= monthEnd(month) && (c.ends_on == null || c.ends_on >= monthStart(month));

/** The month's money out as the statement reports it: expenses (fixed costs included) + payroll. */
export const monthTotal = (lines: { expenses: number; payroll: number }): number =>
  lines.expenses + lines.payroll;
