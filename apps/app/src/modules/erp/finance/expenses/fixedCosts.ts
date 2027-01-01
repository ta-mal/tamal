/** The pure rules of Finanzas › Gastos y nómina › Costos fijos (#1117). Amounts are integer centavos. */
import {
  isApiError,
  type Centavos,
  type RecurringExpense,
  type RecurringExpenseCreate,
  type RecurringExpenseUpdate,
} from '@tamal/api-client';
import { monthDays } from './month';
import { addDays } from './payroll';

export interface FixedCostForm {
  name: string;
  cents: number;
  categoryId: string;
  endsOn: string;
}

export function fixedCostCreateBody(f: {
  name: string;
  cents: number;
  categoryId: string;
  place: string;
  from: string;
}): RecurringExpenseCreate {
  return {
    location_id: f.place,
    category_id: f.categoryId,
    name: f.name.trim(),
    amount: f.cents as Centavos,
    starts_on: f.from,
  };
}

/**
 * Always carries the row's `version` (optimistic concurrency); only the fields that changed go
 * with it. A new amount carries no `applies_from`: the server uses its own business day.
 */
export function fixedCostUpdateBody(
  old: RecurringExpense,
  f: FixedCostForm,
): RecurringExpenseUpdate {
  const name = f.name.trim();
  return {
    version: old.version,
    ...(name !== old.name ? { name } : {}),
    ...(f.cents !== old.amount ? { amount: f.cents as Centavos } : {}),
    ...(f.categoryId !== old.category_id ? { category_id: f.categoryId } : {}),
    ...(f.endsOn !== (old.ends_on ?? '') ? { ends_on: f.endsOn === '' ? null : f.endsOn } : {}),
  };
}

/** Another device saved this row first. */
export const isVersionConflict = (error: unknown): boolean =>
  isApiError(error) && error.code === 'version_conflict';

/**
 * What a monthly cost charges each open day of the month of `day`, as the server rounds it: the
 * API gives a day only per category. To read, never to add up into a figure of the statement: the
 * month's last day takes the centavos left over.
 */
export const perDay = (cost: RecurringExpense, closed: readonly number[], day: string): number =>
  Math.floor(cost.amount / monthDays(cost, closed, day));

/**
 * The row a change left on the server, when its answer was lost: the same row, or, for a new
 * amount of one that had started, the row that begins the day after the old one now ends.
 */
export function storedFixedCost(
  rows: readonly RecurringExpense[],
  old: RecurringExpense,
  f: FixedCostForm,
): RecurringExpense | undefined {
  const now = rows.find((c) => c.id === old.id);
  if (now === undefined) return undefined;
  const holds = (c: RecurringExpense) =>
    c.name === f.name.trim() &&
    c.amount === f.cents &&
    c.category_id === f.categoryId &&
    (c.ends_on ?? '') === f.endsOn;
  if (holds(now)) return now;
  const { ends_on: end } = now;
  if (f.cents === old.amount || end == null) return undefined;
  return rows.find(
    (c) => c.location_id === old.location_id && c.starts_on === addDays(end, 1) && holds(c),
  );
}
