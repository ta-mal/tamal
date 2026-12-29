/** The pure rules of "Tu resumen del sábado" (#214): the day told, its two charts and its text. */
import type { StatementLines, StatementPeriod } from '@tamal/api-client';
import { addDays } from './periods';
import { type DateRange, isLoss, percentOf, pesos, previousName, WEEKDAYS } from './summary';
import { SUMMARY_ES, DAILY_ES as T } from './summaryStrings';

/** How far back the last day with sales is looked for, with its week and the same weekday before. */
const BACK = 21;
export const searched = (today: string): DateRange => ({
  start: addDays(today, -BACK),
  end: addDays(today, -1),
});

type Days = readonly Pick<StatementPeriod, 'start' | 'lines'>[];

/** The last day that sold something before today; null when none did in three weeks. */
export function lastDay(days: Days, today: string): string | null {
  const sold = days.filter((d) => d.start < today && d.lines.net_sales > 0).map((d) => d.start);
  return sold.sort().at(-1) ?? null;
}

export const weekday = (date: string): string =>
  WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? '';
/** "sábado 19 de diciembre" */
export const longDay = (date: string): string => {
  const month = new Intl.DateTimeFormat('es-MX', { month: 'long', timeZone: 'UTC' });
  const at = new Date(`${date}T00:00:00Z`);
  return `${weekday(date)} ${String(at.getUTCDate())} de ${month.format(at)}`;
};
export const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The seven days up to `day`; null for one with no figure, 0 for one that did not sell. */
export const weekOf = (days: Days, day: string): { date: string; sales: number }[] =>
  Array.from({ length: 7 }, (_, i) => {
    const date = addDays(day, i - 6);
    return { date, sales: days.find((d) => d.start === date)?.lines.net_sales ?? 0 };
  });

export type Piece = 'sales' | 'supplies' | 'costs' | 'rest';
/**
 * From what was sold to what was left, in centavos and in % of one scale: each piece starts where
 * the one before it ends, and a loss is what goes past the sales.
 */
export function waterfall(l: StatementLines): {
  key: Piece;
  centavos: number;
  from: number;
  width: number;
}[] {
  // a count that found more than expected can leave this below zero: its bar is then empty
  const supplies = l.cost_of_goods + l.waste_value + l.inventory_shortage;
  const costs = l.payroll + l.expenses + l.card_fees;
  const spent = supplies + costs;
  const scale = Math.max(l.net_sales, spent, 1);
  const at = (a: number, b: number) => {
    const [from, to] = [Math.max(0, Math.min(a, b)), Math.max(0, a, b)];
    return { from: (from / scale) * 100, width: ((to - from) / scale) * 100 };
  };
  return [
    { key: 'sales', centavos: l.net_sales, ...at(0, l.net_sales) },
    { key: 'supplies', centavos: supplies, ...at(0, supplies) },
    { key: 'costs', centavos: costs, ...at(supplies, spent) },
    { key: 'rest', centavos: Math.abs(l.net_profit), ...at(spent, l.net_sales) },
  ];
}

/** The day told: its statement's lines and how many tickets it had. */
export interface Told {
  date: string;
  lines: StatementLines;
  tickets: number;
  /** The net sales of the same weekday one week before; 0 without them. */
  before: number;
}

/** "Vendiste $24,860 en 71 cuentas, 8% más que el sábado pasado.", with the figure apart. */
export function soldParts({ date, lines, tickets, before }: Told): [string, string, string] {
  const pct = before === 0 ? null : Math.round((lines.net_sales / before - 1) * 100);
  const was = previousName({ start: date, end: date });
  return [T.sold, pesos(lines.net_sales), T.inTickets(tickets, T.change(pct, was))];
}

export interface Place {
  id: string;
  name: string;
  sales: number;
  profit: number;
}

/** The same day in a message: whole sentences, no charts. */
export function digestText(
  business: string,
  day: Told,
  places: readonly Place[],
  held: number,
  alerts: number,
): string {
  const { lines } = day;
  const loss = isLoss(lines.net_profit);
  const left = percentOf(Math.abs(lines.net_profit), lines.net_sales);
  const costs = pesos(lines.payroll + lines.expenses + lines.card_fees);
  const blocks = [
    [`${business}, ${longDay(day.date)}`],
    [
      `${loss ? SUMMARY_ES.result.loss : SUMMARY_ES.result.profit}: ${pesos(Math.abs(lines.net_profit))}${left === null ? '' : ` (${T.ofSales(left)})`}.`,
      soldParts(day).join(''),
      T.gross(pesos(lines.gross_profit), percentOf(lines.gross_profit, lines.net_sales)),
      loss ? T.notEnough(costs) : T.costs(costs),
    ],
    places.map((p) =>
      T.placeLine(p.name, pesos(p.sales), isLoss(p.profit), pesos(Math.abs(p.profit))),
    ),
    [...(held > 0 ? [`${T.held(held)}.`] : []), ...(alerts > 0 ? [`${T.alerts(alerts)}.`] : [])],
  ];
  return blocks
    .filter((b) => b.length > 0)
    .map((b) => b.join('\n'))
    .join('\n\n');
}
