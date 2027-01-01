/** The pure rules of Finanzas › Resumen as a board (#2058): the costs, their detail and the chart. */
import type { PaletteColor, StatementLines, StatementPeriod } from '@tamal/api-client';
import { shares } from '../../../ui/shares';
import { upper } from './daily';
import {
  addDays,
  type ChartUnit,
  type ComparisonGap,
  datesText,
  difference,
  type Gap,
  type UnevenDays,
} from './periods';
import { terminalRows } from './statement';
import { formatCentavos } from '../../../strings';
import { SUMMARY_ES } from './summaryStrings';
import { type DateRange, dayMonth, marginOf, monthShort, pesos, weekdayShort } from './summary';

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
  today: string,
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
  const labels = periodLabels(periods, unit, today);
  return periods.map((p, i) => ({
    key: p.start,
    label: labels[i] ?? '',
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

const dayOf = (date: string): string => String(Number(date.slice(8)));
const lastOfMonth = (date: string): boolean => addDays(date, 1).endsWith('-01');
/** "28–30 dic", "30 nov–6 dic"; one day alone "1 dic". */
export const datesShort = ({ start, end }: DateRange): string =>
  start === end
    ? dayMonth(end)
    : `${start.slice(0, 7) === end.slice(0, 7) ? dayOf(start) : dayMonth(start)}–${dayMonth(end)}`;

/**
 * The name of each point of the chart: "Lun 28" and today "Hoy"; "21–27 dic"; "Nov", or "1–20 dic"
 * for a part of a month. A week and a part of a month say their dates, so a short one is not read
 * as a fall. Months of two years say the year.
 */
export function periodLabels(
  periods: readonly DateRange[],
  unit: ChartUnit,
  today: string,
): string[] {
  const years = new Set(periods.flatMap((p) => [p.start.slice(0, 4), p.end.slice(0, 4)]));
  return periods.map((p) => {
    if (unit === 'day') {
      return p.start === today ? 'Hoy' : upper(`${weekdayShort(p.start)} ${dayOf(p.start)}`);
    }
    if (unit === 'week') return datesShort(p);
    const whole = p.start.endsWith('-01') && lastOfMonth(p.end);
    const name = whole ? upper(monthShort(p.start)) : datesShort(p);
    return years.size > 1 ? `${name} ${p.end.slice(0, 4)}` : name;
  });
}

/** A letter of a name under the chart, in pixels, and the room between two names. */
const LETTER = 7;
const GAP = 6;
/** Half the width of a name: the first and the last stay that far from the sides of the chart. */
export const labelHalf = (label: string): number => (label.length * LETTER) / 2;
/** One of every how many points says its name in a chart this wide, so no two touch. */
export function labelStep(labels: readonly string[], width: number): number {
  const each = width / labels.length;
  const half = Math.max(...labels.map(labelHalf));
  // the name at a side is pushed in, towards the next one
  return Math.max(1, Math.ceil((2 * half + GAP + Math.max(0, half - each / 2)) / each));
}

/** Whole pesos, with the minus the screen uses. */
export const signedPesos = (c: number): string => (c < 0 ? `−${pesos(-c)}` : pesos(c));

/** To the centavo, for the amounts that are read as a sum: whole pesos would miss it by one. */
export const exactPesos = (c: number): string =>
  `${c < 0 ? '−' : ''}${formatCentavos(Math.abs(c)).replace(/\.00$/, '')}`;

/** What the figures are compared with, when it was asked for (#2059). */
export interface Against {
  /** Null while it loads. */
  lines: StatementLines | null;
  gap: Gap | null;
  days: UnevenDays | null;
}
/** Whether a figure has one to compare with: the sales do without costs, never without data. */
export const compares = ({ gap }: Against, isSales: boolean): boolean =>
  gap === null || gap === 'payroll' || (isSales && (gap === 'no-costs' || gap === 'part-costs'));
/** What a figure says instead; "Sin datos" only when the period has none (#2233). */
export const notCompared = ({ gap }: Against): string =>
  gap === 'part-history' || gap === 'no-sales'
    ? SUMMARY_ES.before.notCompared
    : SUMMARY_ES.before.noData;

/** Each missing item refers to its full selected period in the comparison. */
export function comparisonNote(
  found: ComparisonGap | null,
  now: DateRange,
  before: DateRange,
  days: UnevenDays | null,
  today: string,
): string | null {
  const notes: string[] = [];
  if (found?.since !== undefined) {
    const day = found.since;
    const sameYear = [today, now.start, before.start].every(
      (d) => d.slice(0, 4) === day.slice(0, 4),
    );
    // nothing is compared, so the day counts have nothing to say
    return SUMMARY_ES.gap[found.gap](
      sameYear ? dayMonth(day) : datesText({ start: day, end: day }),
    );
  }
  if (found !== null) {
    const dates =
      found.side === 'both'
        ? SUMMARY_ES.before.both(datesText(now), datesText(before))
        : datesText(found.side === 'now' ? now : before);
    notes.push(SUMMARY_ES.gap[found.gap](dates));
  }
  if (days !== null && found?.gap !== 'no-data' && found?.gap !== 'no-sales') {
    notes.push(SUMMARY_ES.before.days(...days));
  }
  return notes.join(' · ') || null;
}

const plus = (value: number, said: string): string => (value > 0 ? `+${said}` : said);
/** "+$13,300", "−$500", or "Igual" when they are the same in whole pesos. */
export function saidDifference(now: number, before: number, days: UnevenDays | null): string {
  const more = difference(now, before, days);
  return more === 0 ? SUMMARY_ES.before.same : plus(more, signedPesos(more));
}
/** "+2.1 puntos", between the two margins as they are read; null when one has none. */
export function saidPoints(
  now: string | null | undefined,
  before: string | null | undefined,
): string | null {
  const [is, was] = [now, before].map((pct) =>
    pct === null || pct === undefined ? null : Math.round(Number(pct) * 10),
  );
  if (is === null || is === undefined || was === null || was === undefined) return null;
  const more = is - was;
  if (more === 0) return SUMMARY_ES.before.same;
  const said = `${more < 0 ? '−' : ''}${(Math.abs(more) / 10).toFixed(1)}`;
  return `${plus(more, said)} ${SUMMARY_ES.before.points}`;
}

/** The statement's own `net_margin_pct`, with one decimal; a dash when it has none. */
export const marginText = (pct: string | null | undefined): string => {
  const margin = marginOf(pct);
  return margin === null ? '—' : `${margin}%`;
};
