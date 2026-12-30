/** The pure rules of Finanzas › Gastos y nómina › Nuevo gasto (#1115). */
import { roleHasPermission, type PaymentMethod, type Role } from '@tamal/api-client';
import { formatCentavos } from '../../../../strings';

/** 9,999,999.99 pesos: the same 7 digits of pesos the POS accepts (`parsePesos`). */
export const MAX_CENTAVOS = 99_999_999;

/**
 * The money keypad works like a cash register: a digit shifts in from the right, so "1", "2",
 * "5", "0", "5", "0" reads $1,250.50. The state is integer centavos, never a float. A key that
 * would pass the limit is ignored. `digits` is "0" to "9" or "00".
 */
export function pushDigits(centavos: number, digits: string): number {
  const next = centavos * 10 ** digits.length + Number(digits);
  return next > MAX_CENTAVOS ? centavos : next;
}

export function eraseDigit(centavos: number): number {
  return Math.floor(centavos / 10);
}

export const amountText = (centavos: number): string => formatCentavos(centavos);

/** The contract's role matrix decides: owner and admin hold `finance.write`, a manager does not. */
export const canRecordExpense = (role: Role): boolean => roleHasPermission(role, 'finance.write');

export const METHODS = [
  { value: 'cash', label: 'Efectivo' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'transfer', label: 'Transferencia' },
] as const satisfies readonly { value: PaymentMethod; label: string }[];

/** Every method the contract knows, as the list says it. */
export const METHOD_NAMES: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  voucher: 'Vales',
  other: 'Otro',
  qr: 'QR',
};

export interface ExpenseLike {
  category_id: string;
  business_date: string;
  created_at: string;
}

interface CategoryLike {
  id: string;
  name?: string | undefined;
  is_active?: boolean | undefined;
}

/** The 5 categories most used by recent expenses, then "Otros"; ties and the rest keep the API's order. */
export function topCategories<C extends CategoryLike>(
  categories: readonly C[],
  recent: readonly ExpenseLike[],
  max = 5,
): C[] {
  const uses = new Map<string, number>();
  for (const e of recent) uses.set(e.category_id, (uses.get(e.category_id) ?? 0) + 1);
  const other = categories.find((c) => c.name === 'Otros' && c.is_active !== false);
  const top = categories
    .filter((c) => c.is_active !== false && c !== other)
    .map((c, order) => ({ c, order, n: uses.get(c.id) ?? 0 }))
    .sort((x, y) => y.n - x.n || x.order - y.order)
    .slice(0, max)
    .map((x) => x.c);
  return other === undefined ? top : [...top, other];
}

export function newestFirst<E extends ExpenseLike>(rows: readonly E[]): E[] {
  return [...rows].sort(
    (a, b) =>
      b.business_date.localeCompare(a.business_date) || b.created_at.localeCompare(a.created_at),
  );
}

/** One fixed colour per category, by its place in the API's list (DESIGN.md, Meaning); past six, grey. */
const CATEGORY_COLORS = [
  'var(--split-payroll)',
  'var(--split-supplies)',
  'var(--split-expenses)',
  'var(--sales)',
  'var(--level-low)',
  'var(--split-fees)',
];

export interface CategoryPart {
  id: string;
  value: number;
  color: string;
}

/**
 * What the listed expenses add up to per category, in the API's order of categories. The income
 * statement has sums by category too, but with the fixed costs in them: not what this list shows.
 */
export function categoryParts(
  rows: readonly { category_id: string; amount: number }[],
  categories: readonly { id: string }[],
): CategoryPart[] {
  const sums = new Map<string, number>();
  for (const e of rows) sums.set(e.category_id, (sums.get(e.category_id) ?? 0) + e.amount);
  const place = (id: string) => {
    const at = categories.findIndex((c) => c.id === id);
    return at < 0 ? categories.length : at;
  };
  return [...sums]
    .sort(([a], [b]) => place(a) - place(b))
    .map(([id, value]) => ({
      id,
      value,
      color: CATEGORY_COLORS[place(id)] ?? 'var(--chart-neutral)',
    }));
}

// "+ Nuevo gasto" on Resumen opens Gastos y nómina with the form open: a one-shot mark in the
// address bar that the expenses screen reads once and clears.
const NEW_MARK = 'gasto';
export function askNewExpense(): void {
  const url = new URL(window.location.href);
  url.searchParams.set(NEW_MARK, 'nuevo');
  window.history.replaceState(window.history.state, '', url);
}
export const newExpenseAsked = (): boolean =>
  new URLSearchParams(window.location.search).get(NEW_MARK) === 'nuevo';
export function clearNewExpense(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(NEW_MARK)) return;
  url.searchParams.delete(NEW_MARK);
  window.history.replaceState(window.history.state, '', url);
}
