import { newIdempotencyKey, type ShiftReport } from '@tamal/api-client';
import { shiftReportTicket, type TicketContext } from '@tamal/tickets';
import type { PrintQueue } from './jobQueue';

/**
 * Prints the corte of a closed shift through the queue (#175). The first press prints it; a
 * press after that is a reprint, so it comes out marked REIMPRESIÓN. Either way the person is
 * not kept waiting: a printer that is off holds the ticket and the queue tries again. A past corte
 * (`reprint`, "Cortes anteriores", #2000) is always a reprint: its original came out at the close,
 * maybe on another tablet, so even its first press here is marked and never opens the drawer.
 */
export function printShiftReport(
  queue: PrintQueue,
  input: {
    shiftId: string;
    report: ShiftReport;
    context: TicketContext;
    nowIso: string;
    reprint?: boolean;
  },
): 'printing' | 'copy' {
  const prefix = `shift:${input.shiftId}:`;
  if (input.reprint === true) {
    const ticket = shiftReportTicket({
      report: input.report,
      printedAt: input.nowIso,
      context: input.context,
    });
    const id = `${prefix}copy:${newIdempotencyKey().slice(0, 8)}`;
    queue.submit(
      {
        id,
        stationId: 'cashier',
        stationName: input.context.location.name,
        document: 'report',
        ticket: { ...ticket, openDrawer: false, copy: true },
      },
      { copy: true },
    );
    return 'copy';
  }
  // The latest corte of this shift in the queue that is not itself a copy.
  const before = [...queue.jobs()]
    .reverse()
    .find((held) => held.id.startsWith(prefix) && !held.copy);
  if (before !== undefined) {
    // One that never came out is tried again; a second copy of nothing would be a first print
    // marked REIMPRESIÓN. One in the printer's hands is left alone.
    if (before.state === 'printed' || before.state === 'uncertain') {
      queue.reprintAsCopy(before.id);
      return 'copy';
    }
    queue.retry(before.id);
    return 'printing';
  }
  // A new id each time nothing of this corte is in the queue: the driver remembers the ids it
  // printed, so an id that was printed and discarded would answer "printed" with no paper.
  const id = `${prefix}${newIdempotencyKey().slice(0, 8)}`;
  queue.submit({
    id,
    stationId: 'cashier',
    stationName: input.context.location.name,
    document: 'report',
    ticket: shiftReportTicket({
      report: input.report,
      printedAt: input.nowIso,
      context: input.context,
    }),
  });
  return 'printing';
}
