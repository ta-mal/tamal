/** The pure rules of "Dinero perdido" (#210): its days, and how a line is said. */
import type { LossLine, LossReport, PriceRiseLine } from '@tamal/api-client';
import { big, bigCost, micro, qtyText, wire } from '../inventory/rules';
import { monthEnd, monthLabel, monthStart } from './expenses/month';
import type { DateRange } from './summary';
import { LOST_ES as T } from './summaryStrings';

/** The month of the last day chosen, up to that day or today, whichever comes first. */
export function lostRange(end: string, today: string): DateRange {
  const last = end < today ? end : today;
  return { start: monthStart(last), end: last };
}

/** "Diciembre, hasta hoy", "Diciembre, hasta el 10", "Noviembre"; another year is said. */
export function lostPeriod({ end }: DateRange, today: string): string {
  const sameYear = end.slice(0, 4) === today.slice(0, 4);
  const month = sameYear ? monthLabel(end).slice(0, -5) : monthLabel(end);
  if (end === today) return T.hastaHoy(month);
  return end === monthEnd(end) ? month : T.hastaEl(month, Number(end.slice(8)));
}

export const PARTS = ['shortage', 'waste', 'price_rises'] as const;
export type Part = (typeof PARTS)[number];

export interface LostRow {
  id: string;
  name: string;
  says: string;
  value: number;
}

const saysTimes = (x: LossLine, says: (qty: string, n: number) => string): LostRow => ({
  id: x.ingredient_id,
  name: x.name,
  says: says(qtyText(micro(x.qty) ?? 0n, x.base_unit), x.times),
  value: x.value,
});

function saysRise(x: PriceRiseLine): LostRow {
  const unit = x.base_unit;
  const elsewhere = micro(x.counted_elsewhere_qty) ?? 0n;
  const more = wire((micro(x.new_unit_cost) ?? 0n) - (micro(x.old_unit_cost) ?? 0n));
  const left = (micro(x.qty) ?? 0n) - elsewhere;
  const says = T.subida(bigCost(more, unit), big(unit), qtyText(left, unit));
  return {
    id: `${x.purchase_id}:${x.ingredient_id}`,
    name: x.name,
    says: elsewhere > 0n ? `${says}. ${T.sinContar(qtyText(elsewhere, unit))}` : says,
    value: x.value,
  };
}

/** The lines of a part, the most money first, as the API sends them. */
export function lostRows(report: LossReport, part: Part): LostRow[] {
  if (part === 'price_rises') return report.price_rises.lines.map(saysRise);
  const lines = report[part]?.lines ?? [];
  return lines.map((x) => saysTimes(x, part === 'waste' ? T.enMermas : T.enConteos));
}

/** What the total leaves out: the branches nobody counted, when another one was. */
export function lostGap(
  report: LossReport,
  locations: readonly { id: string; name: string }[],
): string | null {
  const missing = report.uncounted_location_ids;
  if (missing.length === 0 || report.total === null) return null;
  const only = locations.find((l) => l.id === missing[0])?.name;
  return missing.length === 1 && only !== undefined
    ? T.faltaUna(only)
    : T.faltanVarias(missing.length);
}
