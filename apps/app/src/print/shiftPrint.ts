import type { ShiftReport } from '@tamal/api-client';
import { shiftReportTicket, type TicketContext } from '@tamal/tickets';
import type { PrintQueue } from './jobQueue';

/**
 * Prints the corte of a closed shift through the queue (#175). The first press prints it; a
 * press after that is a reprint, so it comes out marked REIMPRESIÓN. Either way the person is
 * not kept waiting: a printer that is off holds the ticket and the queue tries again.
 */
export function printShiftReport(
  queue: PrintQueue,
  input: { shiftId: string; report: ShiftReport; context: TicketContext; nowIso: string },
): 'printing' | 'copy' {
  const id = `shift:${input.shiftId}`;
  const before = queue.jobs().find((held) => held.id === id);
  if (before !== undefined) {
    // One that never came out is tried again; a second copy of nothing would be a first print
    // marked REIMPRESIÓN. One in the printer's hands is left alone.
    if (before.state === 'printed' || before.state === 'uncertain') {
      queue.reprintAsCopy(id);
      return 'copy';
    }
    queue.retry(id);
    return 'printing';
  }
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
