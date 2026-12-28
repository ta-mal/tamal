import { centavos, type Centavos, type ShiftReport } from '@tamal/api-client';
import { row, rule, text, type TicketBlock } from '@tamal/escpos';
import { destinationOf } from './context';
import { formatCentavos, formatDeduction } from './format';
import { paper } from './strings';

/**
 * #1822 (proposed, recommended default "mesas-abiertas", waiter loop r50): the parts of the corte
 * that tie what was sold to what was charged. The screen and the paper print them from this one
 * place (`shiftReportTicket`).
 *
 * - At the top, "Mesas abiertas: 4 · $630.00 pendientes" and one line per table open at the cut,
 *   with what it still owes and what is already charged of it (`open_orders`).
 * - "Venta neta (con IVA)" is the closed bills' sales less this drawer's refunds; with a refund it
 *   shows both parts under it.
 * - "CUADRE DE COBROS": Venta neta + cobros a cuenta de mesas abiertas + cobros de ventas de otros
 *   cortes - ventas cobradas en otro turno + propinas - propinas devueltas = total cobrado neto
 *   (the money by method and its tips, less what the refunds gave back). A corte whose rows do
 *   not meet (a closed bill paid more or less than its total, a QR payment in review) prints the
 *   rest as "Diferencia por revisar", so every row always adds up.
 */

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
const cents = (value: bigint): Centavos =>
  centavos(Number(value > MAX ? MAX : value < -MAX ? -MAX : value));
const big = (value: number | undefined | null): bigint => BigInt(value ?? 0);

export interface TieOut {
  closedSales: Centavos;
  refunds: Centavos;
  netSales: Centavos;
  onOpenOrders: Centavos;
  otherCortes: Centavos;
  paidElsewhere: Centavos;
  tips: Centavos;
  refundTips: Centavos;
  rest: Centavos;
  total: Centavos;
}

/** The rows of "CUADRE DE COBROS", each from the report; `rest` makes them meet `total`. */
export function corteTieOut(report: ShiftReport): TieOut {
  const refunds = big(report.dish_refunds);
  const refundTips = big(report.dish_refund_tips);
  const net = big(report.net_sales) - refunds;
  const open = big(report.paid_on_open_orders);
  // a report from before v0.192.0 has no `paid_on_open_orders`: all of it is "otros cortes"
  const other = big(report.paid_not_in_sales) - open;
  const elsewhere = big(report.sales_paid_elsewhere);
  const tips = big(report.tips);
  const charged = report.by_method.reduce((sum, m) => sum + big(m.amount), 0n);
  const total = charged + tips - refunds - refundTips;
  const parts = net + open + (other > 0n ? other : 0n) - elsewhere + tips - refundTips;
  return {
    closedSales: cents(big(report.net_sales)),
    refunds: cents(refunds),
    netSales: cents(net),
    onOpenOrders: cents(open),
    otherCortes: cents(other > 0n ? other : 0n),
    paidElsewhere: cents(elsewhere),
    tips: cents(tips),
    refundTips: cents(refundTips),
    rest: cents(total - parts),
    total: cents(total),
  };
}

/** "Mesas abiertas: n · $X pendientes", then each table; nothing when none is open. */
export function openOrdersBlocks(report: ShiftReport): TicketBlock[] {
  const count = report.open_orders_count ?? 0;
  if (count === 0) return [];
  const due = report.open_orders_due ?? centavos(0);
  const blocks: TicketBlock[] = [
    rule(),
    text(paper.shift.openOrders(count, formatCentavos(due)), { bold: true }),
  ];
  const listed = report.open_orders ?? [];
  for (const each of listed) {
    // "Mesa 5", "Para llevar · Ana", as the bill names it; the folio when it says nothing more
    const where = destinationOf(each);
    const said = each.table_label != null || each.name != null;
    blocks.push(row(said ? where : `${where} ${each.folio}`, formatCentavos(each.due)));
    if (each.paid > 0) {
      const words = paper.shift.openOrderPaid(
        formatCentavos(each.paid),
        formatCentavos(each.total),
      );
      blocks.push(text(`   ${words}`));
    }
  }
  if (count > listed.length) blocks.push(text(paper.shift.omitted(count - listed.length)));
  blocks.push(text(paper.shift.openOrdersNote));
  return blocks;
}

/** "Venta neta (con IVA)": the closed bills' sales less the refunds, with both when there is one. */
export function netSalesBlocks(report: ShiftReport): TicketBlock[] {
  const tie = corteTieOut(report);
  const blocks: TicketBlock[] = [
    row(paper.shift.netSales, formatCentavos(tie.netSales), { bold: true }),
  ];
  if (tie.refunds > 0) {
    blocks.push(
      row(`   ${paper.shift.closedSales}`, formatCentavos(tie.closedSales)),
      row(`   ${paper.shift.refunds}`, formatDeduction(tie.refunds)),
    );
  }
  return blocks;
}

/**
 * "CUADRE DE COBROS", under the money by method; only when a sale and the money differ (a refund,
 * a cobro on an open table or of another corte, a sale paid in another drawer, or a rest).
 */
export function tieOutBlocks(report: ShiftReport): TicketBlock[] {
  const tie = corteTieOut(report);
  const differ =
    tie.refunds > 0 ||
    tie.refundTips > 0 ||
    tie.onOpenOrders > 0 ||
    tie.otherCortes > 0 ||
    tie.paidElsewhere > 0 ||
    tie.rest !== 0;
  if (!differ) return [];
  const blocks: TicketBlock[] = [
    rule(),
    text(paper.shift.tieOut, { bold: true }),
    row(paper.shift.netSales, formatCentavos(tie.netSales)),
  ];
  if (tie.onOpenOrders > 0)
    blocks.push(row(paper.shift.paidOnOpenOrders, formatCentavos(tie.onOpenOrders)));
  if (tie.otherCortes > 0)
    blocks.push(row(paper.shift.paidNotInSales, formatCentavos(tie.otherCortes)));
  if (tie.paidElsewhere > 0)
    blocks.push(row(paper.shift.salesPaidElsewhere, formatDeduction(tie.paidElsewhere)));
  blocks.push(row(paper.shift.tips, formatCentavos(tie.tips)));
  if (tie.refundTips > 0)
    blocks.push(row(paper.shift.tieOutRefundTips, formatDeduction(tie.refundTips)));
  if (tie.rest !== 0) blocks.push(row(paper.shift.tieOutRest, formatCentavos(tie.rest)));
  blocks.push(row(paper.shift.tieOutTotal, formatCentavos(tie.total), { bold: true }));
  return blocks;
}
