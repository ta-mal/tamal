import { centavos, type ShiftReport } from '@tamal/api-client';
import { row, text, type TicketBlock } from '@tamal/escpos';
import { reasonLabel, type TicketContext } from './context';
import { formatCentavos, formatClock, formatQty } from './format';
import { paper } from './strings';

/**
 * #1686 (proposed, recommended default "corte-con-detalle"): each void, remake and reversed
 * payment under its total on the corte, in the courtesies' style (#847): the dish or payment and
 * its amount, the reason, who did it and when, who allowed it. A person the report cannot name
 * prints `?`, never a missing line (an audit gap nobody would see). Nothing on a report from
 * before v0.153.0 (no lists).
 */

const UNKNOWN = '?';
const S = paper.shift;

function nameOf(report: ShiftReport, id: string | null | undefined): string {
  return id == null ? UNKNOWN : (report.staff_names[id] ?? UNKNOWN);
}

/** A note as one line: a device could send line breaks that print a line of their own. */
export function oneLine(note: string | null | undefined): string {
  return (note ?? '').replace(/\s+/g, ' ').trim();
}

/** A reversal's reason in words: ours, else the restaurant's, never an inherited property. */
export function reversalReason(context: TicketContext, code: string): string {
  return Object.hasOwn(S.reversalReasons, code)
    ? (S.reversalReasons[code] ?? code)
    : reasonLabel(context, code);
}

function omittedLine(left: number | undefined): TicketBlock[] {
  return (left ?? 0) > 0 ? [text(`   ${S.omitted(left ?? 0)}`)] : [];
}

// TODO: #1979 print each void in the screen's words ("Anuló Ana · Autorizó Marisol") with the table
/** Each void `voids_count` counts: dish, units, amount, reason, made or not, who, who allowed. */
export function voidCaseBlocks(report: ShiftReport, context: TicketContext): TicketBlock[] {
  const zone = context.location.timezone;
  const blocks: TicketBlock[] = [];
  for (const v of report.void_items ?? []) {
    blocks.push(
      row(`   ${S.caseDish(v.folio, formatQty(v.qty), v.name)}`, formatCentavos(v.amount)),
    );
    blocks.push(text(`      ${S.courtesyReason(reasonLabel(context, v.reason_code))}`));
    const note = oneLine(v.note);
    if (note !== '') blocks.push(text(`      ${S.note(note)}`));
    if (v.was_prepared) blocks.push(text(`      ${S.wasPrepared}`));
    blocks.push(text(`      ${S.voidedBy(nameOf(report, v.by), formatClock(v.at, zone))}`));
    if (v.authorized_by != null) {
      blocks.push(text(`      ${S.authorizedBy(nameOf(report, v.authorized_by))}`));
    }
  }
  return [...blocks, ...omittedLine(report.void_items_omitted)];
}

/** Each remake `remakes_count` counts: dish, what it cost, reason, what changes, who asked. */
export function remakeCaseBlocks(report: ShiftReport, context: TicketContext): TicketBlock[] {
  const zone = context.location.timezone;
  const blocks: TicketBlock[] = [];
  for (const m of report.remake_items ?? []) {
    const cost = m.waste_cost == null ? S.remakeNoCost : formatCentavos(m.waste_cost);
    blocks.push(row(`   ${S.caseDish(m.folio, formatQty(m.qty), m.name)}`, cost));
    if (m.reason_code != null) {
      blocks.push(text(`      ${S.courtesyReason(paper.kitchen.remakeReasonOf(m.reason_code))}`));
    }
    const note = oneLine(m.note);
    if (note !== '') blocks.push(text(`      ${S.remakeChange(note)}`));
    blocks.push(text(`      ${S.remakeBy(nameOf(report, m.by), formatClock(m.at, zone))}`));
    if (m.authorized_by != null) {
      blocks.push(text(`      ${S.authorizedBy(nameOf(report, m.authorized_by))}`));
    }
  }
  return [...blocks, ...omittedLine(report.remake_items_omitted)];
}

/**
 * #1930 (proposed, "platillo-libre"): "Fuera de menú", the dishes not on the menu the shift's
 * sales sold, one line each: quantity x name and what they charged. Nothing when none.
 */
export function offMenuBlocks(report: ShiftReport): TicketBlock[] {
  const rows = report.off_menu_items ?? [];
  if (rows.length === 0) return [];
  return [
    text(S.offMenu, { bold: true }),
    ...rows.map((r) =>
      row(`   ${S.offMenuDish(formatQty(r.qty), r.name)}`, formatCentavos(r.amount)),
    ),
    ...omittedLine(report.off_menu_items_omitted),
  ];
}

/**
 * "Cobros revertidos (n)" with their sum, then each one: method, folio, amount and tip, reason,
 * who reverted it and when, who charged it (when another person), who allowed it or that no
 * manager's PIN did (a "Deshacer cobro"), and whose tip was already paid out. Nothing when none.
 */
export function reversedBlocks(
  report: ShiftReport,
  context: TicketContext,
  detail: boolean,
): TicketBlock[] {
  const count = report.reversed_payments_count ?? 0;
  if (count === 0) return [];
  const zone = context.location.timezone;
  const total = report.reversed_payments_amount ?? centavos(0);
  const blocks: TicketBlock[] = [row(S.reversed(count), formatCentavos(total))];
  if (!detail) return blocks;
  for (const r of report.reversed_payments ?? []) {
    const label = `   ${r.folio} ${paper.bill.method[r.method]}`;
    blocks.push(row(label, formatCentavos(r.amount)));
    if (r.tip > 0) blocks.push(row(`      ${S.methodTips}`, formatCentavos(r.tip)));
    blocks.push(text(`      ${S.courtesyReason(reversalReason(context, r.reason_code))}`));
    const note = oneLine(r.note);
    if (note !== '') blocks.push(text(`      ${S.note(note)}`));
    blocks.push(text(`      ${S.reversedBy(nameOf(report, r.by), formatClock(r.at, zone))}`));
    if (r.charged_by !== r.by)
      blocks.push(text(`      ${S.chargedBy(nameOf(report, r.charged_by))}`));
    blocks.push(
      text(
        `      ${r.authorized_by == null ? S.noManagerPin : S.authorizedBy(nameOf(report, r.authorized_by))}`,
      ),
    );
    if (r.tip_paid_to != null) {
      blocks.push(text(`      ${S.reversedTipPaid(nameOf(report, r.tip_paid_to))}`));
    }
  }
  return [...blocks, ...omittedLine(report.reversed_payments_omitted)];
}
