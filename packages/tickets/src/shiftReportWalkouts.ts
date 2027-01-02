import { centavos, type ShiftReport } from '@tamal/api-client';
import { rule, text, type TicketBlock } from '@tamal/escpos';
import { formatCentavos } from './format';
import { paper } from './strings';

/**
 * #1994 (proposed, recommended default "fuga-gerente"): the bills a guest left without paying,
 * on screen and paper: "SE FUERON SIN PAGAR: 1 · $80.00", then one line per walkout ("Mesa 1 ·
 * F-0001 · Ana · $80.00 (cobrado $50.00) · autorizó Marisol"), its note on its own line, and
 * "+N más" for the rows left out. The waiter is named for the manager's information only:
 * nothing is charged to her. `net_sales` already leaves the walkouts out, so the CUADRE DE
 * COBROS needs no change. None on a corte with none (or from before it).
 */
export function walkoutBlocks(report: ShiftReport): TicketBlock[] {
  const count = report.walkouts_count ?? 0;
  if (count === 0) return [];
  const amount = formatCentavos(report.walkouts_amount ?? centavos(0));
  const blocks: TicketBlock[] = [rule(), text(paper.shift.walkouts(count, amount), { bold: true })];
  for (const entry of report.walkout_items ?? []) {
    const authorizer =
      entry.authorized_by == null ? undefined : report.staff_names[entry.authorized_by];
    const parts = [
      ...(entry.table_label != null ? [paper.table(entry.table_label)] : []),
      entry.folio,
      report.staff_names[entry.waiter_id] ?? '?',
      entry.paid > 0
        ? `${formatCentavos(entry.amount)} ${paper.shift.walkoutPaid(formatCentavos(entry.paid))}`
        : formatCentavos(entry.amount),
      ...(authorizer !== undefined ? [paper.shift.walkoutAuthorized(authorizer)] : []),
    ];
    blocks.push(text(parts.join(' · ')));
    const note = entry.note?.trim();
    if (note !== undefined && note !== '') blocks.push(text(`   ${note}`));
  }
  const omitted = report.walkout_items_omitted ?? 0;
  if (omitted > 0) blocks.push(text(paper.shift.walkoutsMore(omitted)));
  return blocks;
}
