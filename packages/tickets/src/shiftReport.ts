import type { CashMovement, ShiftReport } from '@tamal/api-client';
import { blank, center, row, rule, text, type Ticket, type TicketBlock } from '@tamal/escpos';
import { reasonLabel, type TicketContext } from './context';
import { formatCentavos, formatClock, formatDate, formatDateTime } from './format';
import { paper } from './strings';

/**
 * The cash shift report ("corte de caja"): what was sold, how it was paid, what moved in the
 * drawer and what was counted against what was expected.
 *
 * Every amount is the report's own (`ShiftReport`, computed by the server, or by the device
 * with `@tamal/money` while offline). Nothing is added up here.
 */
export interface ShiftReportInput {
  report: ShiftReport;
  /** When it is printed (ISO). */
  printedAt: string;
  context: TicketContext;
}

function movementBlocks(
  movement: CashMovement,
  report: ShiftReport,
  context: TicketContext,
): TicketBlock[] {
  const zone = context.location.timezone;
  const label = [
    formatClock(movement.created_at, zone),
    paper.shift.movement[movement.kind],
    reasonLabel(context, movement.reason_code),
  ].join(' ');
  // The amount as the document holds it: positive for an entry, an exit or a withdrawal (the
  // word says which), and signed for a correction.
  const blocks: TicketBlock[] = [row(label, formatCentavos(movement.amount))];
  const note = movement.note?.trim();
  if (note !== undefined && note !== '') blocks.push(text(`   ${paper.shift.note(note)}`));
  // The report names its own people: who recorded the movement, and who authorized it.
  const by = report.staff_names[movement.created_by];
  if (by !== undefined) blocks.push(text(`   ${paper.shift.by(by)}`));
  const authorizer =
    movement.authorized_by == null ? undefined : report.staff_names[movement.authorized_by];
  if (authorizer !== undefined) blocks.push(text(`   ${paper.shift.authorizedBy(authorizer)}`));
  return blocks;
}

export function shiftReportTicket(input: ShiftReportInput): Ticket {
  const { report, context } = input;
  const { shift } = report;
  const zone = context.location.timezone;
  const close = shift.close ?? null;

  const blocks: TicketBlock[] = [
    center(paper.shift.heading, { bold: true, size: 'tall' }),
    center(context.businessName),
    center(report.location_name),
  ];
  if (shift.status === 'open')
    blocks.push(center(paper.shift.partial, { invert: true, bold: true }));
  blocks.push(
    rule(),
    row(paper.shift.cashier, report.cashier_name),
    row(paper.shift.businessDate, formatDate(shift.business_date)),
    row(paper.shift.opened, formatDateTime(shift.opened_at, zone)),
  );
  if (close !== null) blocks.push(row(paper.shift.closed, formatDateTime(close.at, zone)));

  blocks.push(
    rule(),
    text(paper.shift.sales, { bold: true }),
    row(paper.shift.netSales, formatCentavos(report.net_sales), { bold: true }),
    row(paper.shift.tax, formatCentavos(report.tax)),
    row(paper.shift.discounts, formatCentavos(report.discounts)),
    row(paper.shift.courtesies, formatCentavos(report.courtesies)),
    row(paper.shift.voids(report.voids_count), formatCentavos(report.voids_amount)),
    row(paper.shift.tips, formatCentavos(report.tips)),
    row(paper.shift.ordersClosed, String(report.orders_closed)),
    row(paper.shift.ordersCancelled, String(report.orders_cancelled)),
    row(paper.shift.ordersReopened, String(report.orders_reopened)),
    rule(),
    text(paper.shift.byMethod, { bold: true }),
  );
  for (const method of report.by_method) {
    blocks.push(
      row(
        paper.shift.methodCount(paper.bill.method[method.method], method.count),
        formatCentavos(method.amount),
      ),
    );
    if (method.tips > 0)
      blocks.push(row(`   ${paper.shift.methodTips}`, formatCentavos(method.tips)));
  }

  blocks.push(rule(), text(paper.shift.movements, { bold: true }));
  if (report.cash_movements.length === 0) blocks.push(text(paper.shift.noMovements));
  for (const movement of report.cash_movements) {
    blocks.push(...movementBlocks(movement, report, context));
  }

  blocks.push(
    rule(),
    text(paper.shift.drawer, { bold: true }),
    row(paper.shift.openingFloat, formatCentavos(shift.opening_float)),
    row(paper.shift.expected, formatCentavos(report.expected_cash)),
  );
  if (report.counted_cash !== undefined && report.counted_cash !== null) {
    blocks.push(row(paper.shift.counted, formatCentavos(report.counted_cash)));
  }
  const difference = report.difference;
  if (difference !== undefined && difference !== null) {
    const label =
      difference > 0 ? paper.shift.over : difference < 0 ? paper.shift.short : paper.shift.exact;
    blocks.push(row(label, formatCentavos(difference), { bold: true, size: 'tall' }));
  }

  const counted = close?.counted ?? [];
  if (counted.length > 0) {
    blocks.push(rule(), text(paper.shift.count, { bold: true }));
    for (const each of counted) {
      blocks.push(text(paper.shift.countLine(each.count, formatCentavos(each.denomination))));
    }
  }
  const note = close?.note?.trim();
  if (note !== undefined && note !== '') blocks.push(text(paper.shift.note(note)));

  blocks.push(
    rule(),
    blank(2),
    rule(),
    center(paper.shift.signCashier),
    blank(2),
    rule(),
    center(paper.shift.signManager),
    blank(),
    center(paper.shift.printed(formatDateTime(input.printedAt, zone))),
    blank(),
  );

  return {
    kind: 'shift_report',
    title: paper.shift.title(report.cashier_name, formatDate(shift.business_date)),
    blocks,
    copyLabel: paper.copy,
  };
}
