/**
 * The pure rules of Finanzas › Desglose "Qué cambió" (#1234): why the profit moved against the
 * previous period, line by line, in words an owner reads at a glance.
 */
import type { StatementLines } from '@tamal/api-client';
import { formatCentavos } from '../../../strings';
import { compareMoney, type MoneyChange } from './summary';

const pesos = (c: number) =>
  formatCentavos(Math.round(Math.abs(c) / 100) * 100).replace(/\.00$/, '');

type LineKey = 'net_sales' | 'cost_of_goods' | 'payroll' | 'card_fees' | 'expenses';
export interface WhyRow {
  key: LineKey;
  title: string;
  note: string;
  /** Centavos this line added to (+) or took from (−) the profit. */
  effect: number;
  change: MoneyChange;
}
export interface Why {
  title: string;
  rows: WhyRow[];
  /** The profit's own change, centavos. */
  total: number;
}

// A change under 2 % of the previous value, or under $500, reads as "casi igual".
const almostSame = (now: number, before: number) =>
  Math.abs(now - before) < 50_000 || Math.abs(now - before) * 50 < Math.abs(before);

const TITLES: Record<LineKey, { up: string; down: string; same: string }> = {
  net_sales: { up: 'Vendiste más', down: 'Vendiste menos', same: 'Vendiste casi lo mismo' },
  cost_of_goods: {
    up: 'Gastaste más en insumos',
    down: 'Gastaste menos en insumos',
    same: 'Insumos casi iguales',
  },
  payroll: { up: 'Pagaste más nómina', down: 'Pagaste menos nómina', same: 'Nómina casi igual' },
  card_fees: {
    up: 'Más comisiones de tarjeta',
    down: 'Menos comisiones de tarjeta',
    same: 'Comisiones casi iguales',
  },
  expenses: { up: 'Gastos subieron', down: 'Gastos bajaron', same: 'Gastos casi iguales' },
};

const of100 = (v: number, sales: number) => Math.round((v * 100) / sales);

function note(key: LineKey, now: StatementLines, before: StatementLines): string {
  if (key === 'net_sales') {
    if (before.net_sales <= 0) return 'No hay ventas antes para comparar.';
    const pct = Math.round(((now.net_sales - before.net_sales) * 100) / before.net_sales);
    if (pct === 0) return 'Casi lo mismo que antes.';
    return `Las ventas ${pct > 0 ? 'subieron' : 'bajaron'} ${Math.abs(pct)}%.`;
  }
  if (key === 'card_fees') return 'Se mueven con lo que cobras con tarjeta.';
  if (key === 'expenses') {
    const moved = categoryChanges(now, before);
    const up = moved.filter((c) => c.diff > 0).sort((a, b) => b.diff - a.diff)[0];
    const down = moved.filter((c) => c.diff < 0).sort((a, b) => a.diff - b.diff)[0];
    const parts = [up && `Subió: ${up.name}.`, down && `Bajó: ${down.name}.`].filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : 'Sin cambios por concepto.';
  }
  if (now.net_sales <= 0 || before.net_sales <= 0) return '';
  return `De cada $100: de $${of100(before[key], before.net_sales)} a $${of100(now[key], now.net_sales)}.`;
}

function title(diff: number, profit: number, was: string): string {
  if (diff === 0) return `¿Qué cambió contra ${was}?`;
  const verb = profit < 0 ? 'perdiste' : 'ganaste';
  // a loss that shrinks is "perdiste menos": the words follow the loss, not the sign of the change
  const more = profit < 0 ? diff < 0 : diff > 0;
  return `¿Por qué ${verb} ${pesos(diff)} ${more ? 'más' : 'menos'}?`;
}

export function whyChanged(now: StatementLines, before: StatementLines, was: string): Why {
  const keys: LineKey[] = ['net_sales', 'cost_of_goods', 'payroll', 'card_fees', 'expenses'];
  const rows = keys.map((key): WhyRow => {
    const kind = key === 'net_sales' ? 'income' : 'cost';
    const diff = now[key] - before[key];
    const words = TITLES[key];
    return {
      key,
      title: almostSame(now[key], before[key]) ? words.same : diff > 0 ? words.up : words.down,
      note: note(key, now, before),
      effect: kind === 'income' ? diff : -diff,
      change: compareMoney(now[key], before[key], kind),
    };
  });
  const total = now.net_profit - before.net_profit;
  return { title: title(total, now.net_profit, was), rows, total };
}

/** Insumos + nómina as % of sales (1 decimal): sano up to 60, cuidado to 65, alto above. */
export interface PrimeCost {
  pct: number;
  previous: number | null;
  band: 'good' | 'watch' | 'high';
}
const primePct = (l: StatementLines) =>
  l.net_sales > 0 ? Math.round(((l.cost_of_goods + l.payroll) * 1000) / l.net_sales) / 10 : null;
export function primeCost(now: StatementLines, before: StatementLines | null): PrimeCost | null {
  const pct = primePct(now);
  if (pct === null) return null;
  return {
    pct,
    previous: before ? primePct(before) : null,
    band: pct <= 60 ? 'good' : pct <= 65 ? 'watch' : 'high',
  };
}

export interface CategoryChange {
  id: string;
  name: string;
  diff: number;
  /** Whole percent against before; null when the category is new this period. */
  pct: number | null;
}
function categoryChanges(now: StatementLines, before: StatementLines): CategoryChange[] {
  const all = [...now.expenses_by_category, ...before.expenses_by_category];
  return [...new Set(all.map((c) => c.category_id))].map((id) => {
    const a = now.expenses_by_category.find((c) => c.category_id === id)?.amount ?? 0;
    const b = before.expenses_by_category.find((c) => c.category_id === id)?.amount ?? 0;
    const name = all.find((c) => c.category_id === id)?.name ?? '';
    return { id, name, diff: a - b, pct: b === 0 ? null : Math.round(((a - b) * 100) / b) };
  });
}

/** The three expense categories that moved most (by pesos), none that did not move. */
export function biggestExpenseChanges(
  now: StatementLines,
  before: StatementLines,
): CategoryChange[] {
  return categoryChanges(now, before)
    .filter((c) => c.diff !== 0)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
    .slice(0, 3);
}
