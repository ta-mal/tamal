import type { DiscountItem, ReasonTotal, ShiftReport } from '@tamal/api-client';
import { row, text, type TicketBlock } from '@tamal/escpos';
import { reasonLabel, type TicketContext } from './context';
import { formatCentavos, formatClock, formatPercent } from './format';
import { oneLine } from './shiftReportCases';
import { paper } from './strings';

/**
 * #1800 (proposed, recommended default "descuentos-en-corte"): under "Descuentos" and "Cortesías",
 * each total summed by reason (the subtotals add up to the total: "Descuentos" counts the
 * courtesies too, so they close its list as one line), then each discount that is not a dish's
 * courtesy: the bill and table, the dish or the whole bill, the value, the amount, the reason,
 * who gave it and when, who allowed it. A person the report cannot name prints `?`, never a
 * missing line. Nothing on a report from before v0.187.0 (no lists).
 */

const UNKNOWN = '?';
const S = paper.shift;

/** "C-0003 Mesa 1": the bill, and its table when it has one. */
export function billOf(item: { folio: string; table_label?: string | null }): string {
  const table = oneLine(item.table_label);
  return table === '' ? item.folio : `${item.folio} ${table}`;
}

/** "50%" or "Cortesía"; null for an amount off (its amount says it). */
export function discountValue(item: DiscountItem): string | null {
  if (item.kind === 'percent' && item.percent != null) return formatPercent(item.percent);
  return item.kind === 'courtesy' ? S.courtesyValue : null;
}

function reasonRows(context: TicketContext, reasons: readonly ReasonTotal[]): TicketBlock[] {
  return reasons.map((r) =>
    row(
      `  ${S.reasonTotal(reasonLabel(context, r.reason_code), r.count)}`,
      formatCentavos(r.amount),
    ),
  );
}

/** How many courtesies `courtesies` counts (every one, listed or not). */
export function courtesyCount(report: ShiftReport): number {
  return (report.courtesy_reasons ?? []).reduce((n, r) => n + r.count, 0);
}

/** Under "Descuentos": by reason, the courtesies as one line, then each discount (`detail`). */
export function discountBlocks(
  report: ShiftReport,
  context: TicketContext,
  detail: boolean,
): TicketBlock[] {
  if (!detail) return [];
  const blocks = reasonRows(context, report.discount_reasons ?? []);
  const comped = courtesyCount(report);
  if (blocks.length > 0 && comped > 0)
    blocks.push(row(`  ${S.courtesiesInDiscounts(comped)}`, formatCentavos(report.courtesies)));
  const zone = context.location.timezone;
  const who = (id: string | null | undefined) =>
    id == null ? UNKNOWN : (report.staff_names[id] ?? UNKNOWN);
  for (const d of report.discount_items ?? []) {
    const what = d.name == null ? S.discountWhole : oneLine(d.name);
    blocks.push(row(`   ${S.discountCase(billOf(d), what)}`, formatCentavos(d.amount)));
    const reason = reasonLabel(context, d.reason_code);
    const value = discountValue(d);
    const said = value === null ? S.courtesyReason(reason) : S.discountReason(reason, value);
    blocks.push(text(`      ${said}`));
    const note = oneLine(d.note);
    if (note !== '') blocks.push(text(`      ${S.note(note)}`));
    blocks.push(text(`      ${S.givenBy(who(d.by), formatClock(d.at, zone))}`));
    if (d.authorized_by != null) blocks.push(text(`      ${S.authorizedBy(who(d.authorized_by))}`));
  }
  const left = report.discount_items_omitted ?? 0;
  if (left > 0) blocks.push(text(`   ${S.omitted(left)}`));
  return blocks;
}

/** Under "Cortesías": the courtesies by reason, before each one (`detail`). */
export function courtesyReasonBlocks(
  report: ShiftReport,
  context: TicketContext,
  detail: boolean,
): TicketBlock[] {
  return detail ? reasonRows(context, report.courtesy_reasons ?? []) : [];
}
