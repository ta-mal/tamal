/** The pure rules of Finanzas › Desglose (#1114): the statement lines as table rows. */
import type { StatementLines } from '@tamal/api-client';
import {
  compareMoney,
  type DateRange,
  type MoneyChange,
  type Period,
  previousName,
  splitOf100,
} from './summary';

export interface DetailRow {
  key: string;
  label: string;
  value: number;
  previous: number;
  change: MoneyChange;
}
export interface Row extends DetailRow {
  /** Percent of net sales with one decimal; null without sales. */
  pct: string | null;
  /** Whole pesos of every $100 sold, the same split as "De cada $100" (adds up to 100); null without sales. */
  of100: number | null;
  /** True only for a net profit below zero (pesos lost: the one place the loss red is used). */
  loss: boolean;
  total: boolean;
  /** Present only when the statement returns detail for the line (Gastos by category). */
  detail: DetailRow[];
}

const LINES = [
  ['net_sales', 'Ventas', 'income'],
  ['cost_of_goods', 'Insumos', 'cost'],
  ['gross_profit', 'Margen bruto', 'income'],
  ['expenses', 'Gastos', 'cost'],
  ['payroll', 'Nómina', 'cost'],
  ['card_fees', 'Comisiones de tarjeta', 'cost'],
  ['net_profit', 'Ganancia', 'income'],
] as const;

/** Every category of either period: one only in the previous shows 0 now (a cost that dropped). */
function categoryRows(now: StatementLines, before: StatementLines): DetailRow[] {
  const ids = [
    ...new Set(
      [...now.expenses_by_category, ...before.expenses_by_category].map((c) => c.category_id),
    ),
  ];
  return ids.map((id) => {
    const a = now.expenses_by_category.find((c) => c.category_id === id);
    const b = before.expenses_by_category.find((c) => c.category_id === id);
    const value = a?.amount ?? 0;
    const previous = b?.amount ?? 0;
    return {
      key: id,
      label: (a ?? b)?.name ?? '',
      value,
      previous,
      change: compareMoney(value, previous, 'cost'),
    };
  });
}

export function statementRows(now: StatementLines, before: StatementLines): Row[] {
  const share = (v: number) =>
    now.net_sales > 0 ? ((v * 100) / now.net_sales).toFixed(1).replace('-', '−') : null;
  const split = splitOf100(now);
  const of100: Record<(typeof LINES)[number][0], number | null> | null = split && {
    net_sales: 100,
    cost_of_goods: split.supplies,
    gross_profit: 100 - split.supplies,
    expenses: split.expenses,
    payroll: split.payroll,
    card_fees: split.fees,
    net_profit: split.profit,
  };
  return LINES.map(([key, label, kind]) => {
    const value = now[key];
    const previous = before[key];
    const detail = key === 'expenses' ? categoryRows(now, before) : [];
    return {
      key,
      label,
      value,
      previous,
      change: compareMoney(value, previous, kind),
      pct: share(value),
      of100: of100?.[key] ?? null,
      loss: key === 'net_profit' && value < 0,
      total: key === 'gross_profit' || key === 'net_profit',
      detail,
    };
  });
}

/** "Esta semana" / "Semana pasada": the column heads, from the same names Resumen says. */
export function headers(period: Period, range: DateRange): { current: string; previous: string } {
  const was = previousName(range).replace(/^(el|la) /, '');
  return {
    current: { day: 'Hoy', week: 'Esta semana', month: 'Este mes' }[period],
    previous: was.charAt(0).toUpperCase() + was.slice(1),
  };
}
