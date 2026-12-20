/** The pure rules of Finanzas › Gastos y nómina › Nómina (#1117). One amount per period and branch. */
import type {
  Centavos,
  PayrollEntry,
  PayrollEntryCreate,
  PayrollEntryUpdate,
} from '@tamal/api-client';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const parts = (iso: string): [number, number, number] => {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  return [y, m, d];
};

export function addDays(iso: string, days: number): string {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The Monday-to-Sunday week before the one `today` is in: the usual payroll period. */
export function lastWeek(today: string): { start: string; end: string } {
  const [y, m, d] = parts(today);
  const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  const start = addDays(today, -sinceMonday - 7);
  return { start, end: addDays(start, 6) };
}

export const periodOk = (start: string, end: string): boolean =>
  start !== '' && end !== '' && end >= start;

export const shortDate = (iso: string): string => {
  const [y, m, d] = parts(iso);
  return `${String(d)} ${MONTHS[m - 1] ?? ''} ${String(y)}`;
};

export function periodLabel(start: string, end: string): string {
  const [y1, m1, d1] = parts(start);
  const [y2, m2, d2] = parts(end);
  const first = `${String(d1)} ${MONTHS[m1 - 1] ?? ''}${y1 === y2 ? '' : ` ${String(y1)}`}`;
  return `${first} – ${String(d2)} ${MONTHS[m2 - 1] ?? ''} ${String(y2)}`;
}

export function payrollCreateBody(f: {
  cents: number;
  place: string;
  start: string;
  end: string;
}): PayrollEntryCreate {
  return {
    location_id: f.place,
    period_start: f.start,
    period_end: f.end,
    amount: f.cents as Centavos,
  };
}

/** Carries the row's `version`; only what changed goes with it. */
export function payrollUpdateBody(
  old: PayrollEntry,
  f: { cents: number; start: string; end: string },
): PayrollEntryUpdate {
  return {
    version: old.version,
    ...(f.cents !== old.amount ? { amount: f.cents as Centavos } : {}),
    ...(f.start !== old.period_start ? { period_start: f.start } : {}),
    ...(f.end !== old.period_end ? { period_end: f.end } : {}),
  };
}

export interface PayrollGroup {
  key: string;
  start: string;
  end: string;
  rows: PayrollEntry[];
}

/** Newest period first; the branches of one period stay together in the API's order. */
export function groupByPeriod(entries: readonly PayrollEntry[]): PayrollGroup[] {
  const groups = new Map<string, PayrollGroup>();
  for (const e of entries) {
    const key = `${e.period_start}/${e.period_end}`;
    const g = groups.get(key) ?? { key, start: e.period_start, end: e.period_end, rows: [] };
    g.rows.push(e);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.key.localeCompare(a.key));
}

/** The confirmation title of "Eliminar" in the edit sheet. */
export const deleteQuestion = (place: string, start: string, end: string): string =>
  `¿Eliminar la nómina de ${place} del ${periodLabel(start, end)}?`;
