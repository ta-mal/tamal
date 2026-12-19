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
  /** Null is a "Falta". */
  entry: PayrollEntry | null;
}
export interface PayrollRow {
  place: LocationRef;
  cells: PayrollCell[];
}

/**
 * Branch x week. A week is recorded when an entry of that branch touches it (a fortnight records
 * both of its weeks); the entry of exactly that week wins when there are several.
 */
export function missingPayroll(
  places: readonly LocationRef[],
  weeks: readonly Week[],
  entries: readonly PayrollEntry[],
): PayrollRow[] {
  return places.map((place) => {
    const own = entries.filter((e) => e.location_id === place.id);
    return {
      place,
      cells: weeks.map((week) => {
        const touching = own.filter(
          (e) => e.period_start <= week.end && e.period_end >= week.start,
        );
        const exact = touching.find(
          (e) => e.period_start === week.start && e.period_end === week.end,
        );
        return { week, entry: exact ?? touching[0] ?? null };
      }),
    };
  });
}

const sameName = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
const notEnded = (c: RecurringExpense, month: string): boolean =>
  c.ends_on === null || c.ends_on === undefined || c.ends_on >= monthStart(month);
/** Running some day of the month. */
export const activeIn = (c: RecurringExpense, month: string): boolean =>
  c.starts_on <= monthEnd(month) && notEnded(c, month);

export interface FixedCostGap {
  name: string;
  locationId: string;
  cents: number;
  categoryId: string;
}

/**
 * A fixed cost the branch lacks while every other branch runs it ("Renta" in two of three
 * branches: the third is missing it). A cost scheduled to start later in the branch is not missing.
 * shortcut: the API has no "expected costs", so this reads sibling branches; with one branch there
 * is nothing to compare, upgrade when the API says what each branch is expected to have.
 */
export function missingFixedCosts(
  places: readonly LocationRef[],
  costs: readonly RecurringExpense[],
  month: string,
): FixedCostGap[] {
  if (places.length < 2) return [];
  const names = new Map<string, string>();
  for (const c of costs)
    if (activeIn(c, month)) names.set(c.name.trim().toLowerCase(), c.name.trim());
  const gaps: FixedCostGap[] = [];
  for (const [key, name] of names) {
    for (const place of places) {
      const has = costs.some(
        (c) => c.location_id === place.id && sameName(c.name, key) && notEnded(c, month),
      );
      if (has) continue;
      const others = places
        .filter((p) => p.id !== place.id)
        .map((p) =>
          costs.find((c) => c.location_id === p.id && sameName(c.name, key) && activeIn(c, month)),
        );
      const [model] = others;
      if (model !== undefined && others.every((c) => c !== undefined)) {
        gaps.push({
          name,
          locationId: place.id,
          cents: model.amount,
          categoryId: model.category_id,
        });
      }
    }
  }
  return gaps;
}

/** What the add form starts with when tapping a missing fixed cost. */
export const fixedCostPrefill = (gap: FixedCostGap) => ({
  name: gap.name,
  cents: gap.cents,
  categoryId: gap.categoryId,
  place: gap.locationId,
});

/** The month's money out as the statement reports it: expenses (fixed costs included) + payroll. */
export const monthTotal = (lines: { expenses: number; payroll: number }): number =>
  lines.expenses + lines.payroll;
