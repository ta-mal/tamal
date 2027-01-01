import { centavos, type ShiftReport } from '@tamal/api-client';
import { row, rule, text, type TicketBlock } from '@tamal/escpos';
import { destinationOf } from './context';
import { formatCentavos } from './format';
import { paper } from './strings';

/**
 * #2168 (proposed, recommended default; #1991): "Cuentas cerradas con saldo: 1 · $120.00", then each closed bill that still owes (`owing_orders`): where it was, what it owes,
 * what was charged of it and, for a take-out handed out with "Entregar sin cobrar", that it went
 * out unpaid. Its sale is already in "Venta neta"; nothing when every closed bill is paid. The
 * screen and the paper print it from here (`shiftReportTicket`).
 */
export function owingOrdersBlocks(report: ShiftReport): TicketBlock[] {
  const count = report.owing_orders_count ?? 0;
  if (count === 0) return [];
  const due = report.owing_orders_due ?? centavos(0);
  const blocks: TicketBlock[] = [
    rule(),
    text(paper.shift.owingOrders(count, formatCentavos(due)), { bold: true }),
  ];
  const listed = report.owing_orders ?? [];
  for (const each of listed) {
    const where = destinationOf(each);
    const said = each.table_label != null || each.name != null;
    blocks.push(row(said ? where : `${where} ${each.folio}`, formatCentavos(each.due)));
    const paid = paper.shift.openOrderPaid(formatCentavos(each.paid), formatCentavos(each.total));
    blocks.push(text(`   ${paid}`));
    if (each.handed_out) blocks.push(text(`   ${paper.shift.owingHandedOut}`));
  }
  if (count > listed.length) blocks.push(text(paper.shift.omitted(count - listed.length)));
  blocks.push(text(paper.shift.owingOrdersNote));
  return blocks;
}
