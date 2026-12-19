/** The pure rules of Finanzas › Gastos y nómina › Costos fijos (#1117). Amounts are integer centavos. */
import {
  isApiError,
  type Centavos,
  type RecurringExpense,
  type RecurringExpenseCreate,
  type RecurringExpenseUpdate,
} from '@tamal/api-client';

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
