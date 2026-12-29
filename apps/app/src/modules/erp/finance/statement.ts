/** The pure rules of Finanzas › Desglose (#1354): the income statement and the figures on it. */
import type { ExpenseCategory, StatementLines } from '@tamal/api-client';
import {
  type DateRange,
  isLoss,
  percentOf,
  pesos,
  previousName,
  type ShortPeriod,
} from './summary';
import { SUMMARY_ES } from './summaryStrings';

/** Category id to its kind, archived categories included. */
export type Kinds = ReadonlyMap<string, ExpenseCategory['kind']>;

export interface DetailRow {
  key: string;
  label: string;
  value: number;
  previous: number;
  /** Centavos this line added to (+) or took from (−) the profit. */
  effect: number;
  /** What a card terminal charged and keeps: "Cobró $96,000", "3.8% + IVA". */
  note?: [string, string];
}
export interface Row extends DetailRow {
  /** Percent of net sales with one decimal; null without sales. */
  pct: string | null;
  /** True only for a net profit below zero (pesos lost). */
  loss: boolean;
  total: boolean;
  /** The expense categories inside the line; empty for a line that does not open. */
  detail: DetailRow[];
}

const line = (
  key: string,
  label: string,
  value: number,
  previous: number,
  kind: 'income' | 'cost',
): DetailRow => ({
  key,
  label,
  value,
  previous,
  effect: kind === 'income' ? value - previous : previous - value,
});

/** Every category of either period: one only in the previous shows 0 now (a cost that dropped). */
function categoryRows(now: StatementLines, before: StatementLines): DetailRow[] {
  const all = [...now.expenses_by_category, ...before.expenses_by_category];
  return [...new Set(all.map((c) => c.category_id))].map((id) => {
    const value = now.expenses_by_category.find((c) => c.category_id === id)?.amount ?? 0;
    const previous = before.expenses_by_category.find((c) => c.category_id === id)?.amount ?? 0;
    const name = all.find((c) => c.category_id === id)?.name ?? '';
    return line(id, name, value, previous, 'cost');
  });
}

/** One row per card terminal of either period, the largest first; none without a named one. */
function terminalRows(now: StatementLines, before: StatementLines): DetailRow[] {
  const [is, was] = [now.card_fees_by_terminal, before.card_fees_by_terminal];
  const all = new Map([...was, ...is].map((t) => [t.terminal_id, t]));
  if ([...all.keys()].every((id) => id === null)) return [];
  return [...all.values()]
    .map((t): DetailRow => {
      const mine = is.find((x) => x.terminal_id === t.terminal_id);
      const then = was.find((x) => x.terminal_id === t.terminal_id);
      return {
        ...line(
          t.terminal_id ?? 'no-terminal',
          t.name ?? 'Sin terminal',
          mine?.fee ?? 0,
          then?.fee ?? 0,
          'cost',
        ),
        note: [`Cobró ${pesos(mine?.charged ?? 0)}`, `${t.fee_pct}% + IVA`],
      };
    })
    .sort((a, b) => b.value - a.value);
}

/** The expenses that are fixed; the rest, a category not found included, is variable. */
const fixedOf = (l: StatementLines, kinds: Kinds): number =>
  l.expenses_by_category
    .filter((c) => kinds.get(c.category_id) === 'fixed')
    .reduce((sum, c) => sum + c.amount, 0);

/** `kinds` null: the categories did not load, so the expenses stay as one "Gastos" line. */
export function statementRows(
  now: StatementLines,
  before: StatementLines,
  kinds: Kinds | null,
): Row[] {
  const row = (r: DetailRow, detail: DetailRow[] = []): Row => ({
    ...r,
    pct: percentOf(r.value, now.net_sales),
    loss: r.key === 'net_profit' && r.value < 0,
    total: r.key === 'gross_profit' || r.key === 'net_profit',
    detail,
  });
  const own = (
    key:
      | 'net_sales'
      | 'cost_of_goods'
      | 'waste_value'
      | 'inventory_shortage'
      | 'gross_profit'
      | 'payroll'
      | 'card_fees'
      | 'net_profit',
    label: string,
    kind: 'income' | 'cost',
  ) => row(line(key, label, now[key], before[key], kind));
  const categories = categoryRows(now, before);
  const expenses = (): Row[] => {
    if (kinds === null) {
      return [row(line('expenses', 'Gastos', now.expenses, before.expenses, 'cost'), categories)];
    }
    const fixed = fixedOf(now, kinds);
    const fixedBefore = fixedOf(before, kinds);
    const isFixed = (d: DetailRow) => kinds.get(d.key) === 'fixed';
    return [
      row(line('fixed', 'Gastos fijos', fixed, fixedBefore, 'cost'), categories.filter(isFixed)),
      row(
        line(
          'variable',
          'Gastos variables',
          now.expenses - fixed,
          before.expenses - fixedBefore,
          'cost',
        ),
        categories.filter((d) => !isFixed(d)),
      ),
    ];
  };
  // the counts' line: hidden while it is 0 in both periods; a surplus has its own name
  const shortage = (): Row[] => {
    const value = now.inventory_shortage;
    const previous = before.inventory_shortage;
    if (value === 0 && previous === 0) return [];
    const surplus = value < 0 || (value === 0 && previous < 0);
    const label = surplus ? 'Sobrante de inventario' : 'Faltantes de inventario';
    return [own('inventory_shortage', label, 'cost')];
  };
  return [
    own('net_sales', 'Ventas netas', 'income'),
    own('cost_of_goods', 'Costo de insumos', 'cost'),
    own('waste_value', 'Merma', 'cost'),
    ...shortage(),
    own('gross_profit', 'Utilidad bruta', 'income'),
    own('payroll', 'Nómina', 'cost'),
    ...expenses(),
    { ...own('card_fees', 'Comisiones de tarjeta', 'cost'), detail: terminalRows(now, before) },
    own(
      'net_profit',
      isLoss(now.net_profit) ? SUMMARY_ES.result.loss : SUMMARY_ES.result.profit,
      'income',
    ),
  ];
}

/**
 * The sales that cover every cost: (payroll + fixed) ÷ (1 − variable costs ÷ sales), in centavos.
 * Null without the categories, without sales, or when each peso sold leaves nothing to cover.
 */
export function breakEven(l: StatementLines, kinds: Kinds | null): number | null {
  if (kinds === null || l.net_sales <= 0) return null;
  const fixed = fixedOf(l, kinds);
  const supplies = l.cost_of_goods + l.waste_value + l.inventory_shortage;
  const left = l.net_sales - supplies - (l.expenses - fixed) - l.card_fees;
  if (left <= 0) return null;
  return Math.round(((l.payroll + fixed) * l.net_sales) / left);
}

export interface PrimeCost {
  /** Supplies, waste, inventory shortage and payroll as % of sales, one decimal. */
  pct: number;
  previous: number | null;
  /** Points moved against the previous period. */
  moved: number | null;
  /** Above the normal range (55–65 %). */
  high: boolean;
}
const primePct = (l: StatementLines): number | null =>
  l.net_sales > 0
    ? Math.round(
        ((l.cost_of_goods + l.waste_value + l.inventory_shortage + l.payroll) * 1000) / l.net_sales,
      ) / 10
    : null;
export function primeCost(now: StatementLines, before: StatementLines | null): PrimeCost | null {
  const pct = primePct(now);
  if (pct === null) return null;
  const previous = before === null ? null : primePct(before);
  return {
    pct,
    previous,
    moved: previous === null ? null : Math.round((pct - previous) * 10) / 10,
    high: pct > 65,
  };
}

/** "Esta semana" / "Semana pasada": the column heads, from the same names Resumen says. */
export function headers(
  period: ShortPeriod,
  range: DateRange,
): { current: string; previous: string } {
  const was = previousName(range).replace(/^(el|la) /, '');
  return {
    current: { day: 'Hoy', week: 'Esta semana', month: 'Este mes' }[period],
    previous: was.charAt(0).toUpperCase() + was.slice(1),
  };
}
