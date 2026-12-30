/** The pure rules of Finanzas › Resumen as a board (#2058): the costs, their detail and the chart. */
import type { PaletteColor, StatementLines, StatementPeriod } from '@tamal/api-client';
import { shares } from '../../../ui/shares';
import { upper } from './daily';
import type { ChartUnit } from './periods';
import { terminalRows } from './statement';
import { formatCentavos } from '../../../strings';
import { dayMonth, marginOf, monthShort, pesos, weekdayShort } from './summary';

export type CostKey = 'supplies' | 'payroll' | 'expenses' | 'fees';
export const COST_KEYS: readonly CostKey[] = ['supplies', 'payroll', 'expenses', 'fees'];
export type CostColors = Record<CostKey, PaletteColor>;
/** The colours a restaurant starts with (`chart_colors`), for when they cannot be read. */
export const STARTER_COLORS: CostColors = {
  supplies: 'naranja',
  payroll: 'lila',
  expenses: 'celeste',
  fees: 'rosa',
};

const COST_OF: Record<CostKey, (l: StatementLines) => number> = {
  supplies: (l) => l.cost_of_goods + l.waste_value + l.inventory_shortage,
  payroll: (l) => l.payroll,
  expenses: (l) => l.expenses,
  fees: (l) => l.card_fees,
};

export interface Costs {
  /** The sum of the parts: exactly what the statement takes from the sales. */
  total: number;
  /** `share`: whole percents that add up to 100 (`shares`), or null when `divides` is false. */
  parts: { key: CostKey; value: number; share: string | null }[];
  /**
   * False without costs, and when one is below zero (the counts found more than they lacked): the
   * parts are not slices of the total then, so none says a percent.
   */
  divides: boolean;
}
export function costs(l: StatementLines): Costs {
  const values = COST_KEYS.map((key) => COST_OF[key](l));
  const total = values.reduce((sum, v) => sum + v, 0);
  const divides = total > 0 && values.every((v) => v >= 0);
  const percents = shares(values);
  return {
    total,
    divides,
    parts: COST_KEYS.map((key, i) => ({
      key,
      value: values[i] ?? 0,
      share: divides ? (percents[i] ?? null) : null,
    })),
  };
}

export interface DetailLine {
  key: string;
  label: string;
  value: number;
  note?: [string, string];
}
/**
 * What a cost is made of, as far as the statement says. It gives payroll as one amount, and the
 * card fees too when no terminal has a name: those go by the periods of the chart.
 */
export function costDetail(
  key: CostKey,
  total: StatementPeriod,
  periods: readonly StatementPeriod[],
  unit: ChartUnit,
): DetailLine[] {
  const l = total.lines;
  if (key === 'supplies') {
    const count = l.inventory_shortage;
    return [
      { key: 'cost_of_goods', label: 'Costo de insumos', value: l.cost_of_goods },
      { key: 'waste_value', label: 'Merma', value: l.waste_value },
      ...(count === 0
        ? []
        : [
            {
              key: 'inventory_shortage',
              label: count < 0 ? 'Sobrante de inventario' : 'Faltantes de inventario',
              value: count,
            },
          ]),
    ];
  }
  if (key === 'expenses') {
    return l.expenses_by_category.map((c) => ({
      key: c.category_id,
      label: c.name,
      value: c.amount,
    }));
  }
  const named = key === 'fees' ? terminalRows(l, l) : [];
  if (named.length > 0) return named;
  if (periods.length < 2) return []; // it would only repeat the total
  return periods.map((p) => ({
    key: p.start,
    label: periodLabel(p.start, unit),
    value: COST_OF[key](p.lines),
  }));
}

/** Room for a figure over the highest point and under the lowest, in percent of the plot. */
const OVER = 14;
const UNDER = 12;
/** Where an amount goes in the chart, in percent from the bottom, and where zero is. */
export function plot(points: readonly (readonly [sales: number, profit: number])[]): {
  at: (value: number) => number;
  zero: number;
} {
  const all = points.flat();
  const top = Math.max(0, ...all);
  const low = Math.min(0, ...all);
  const under = low < 0 ? UNDER : 0;
  const at = (value: number) => under + ((value - low) / (top - low || 1)) * (100 - OVER - under);
  return { at, zero: at(0) };
}

/** "Lun 30", "30 nov", "Nov". */
export function periodLabel(start: string, unit: ChartUnit): string {
  if (unit === 'day') return upper(`${weekdayShort(start)} ${String(Number(start.slice(8)))}`);
  return unit === 'week' ? dayMonth(start) : upper(monthShort(start));
}

/** Whole pesos, with the minus the screen uses. */
export const signedPesos = (c: number): string => (c < 0 ? `−${pesos(-c)}` : pesos(c));

/** To the centavo, for the amounts that are read as a sum: whole pesos would miss it by one. */
export const exactPesos = (c: number): string =>
  `${c < 0 ? '−' : ''}${formatCentavos(Math.abs(c)).replace(/\.00$/, '')}`;

/** The statement's own `net_margin_pct`, with one decimal; a dash when it has none. */
export const marginText = (pct: string | null | undefined): string => {
  const margin = marginOf(pct);
  return margin === null ? '—' : `${margin}%`;
};
