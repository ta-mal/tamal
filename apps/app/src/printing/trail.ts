import type { TicketEvent, TicketKind } from '@tamal/pos-documents';
import { printerFor, type PrintingConfig } from './config';
import { isDone, needsAttention, type PrintJob, type PrintQueue } from './queue';

/**
 * What happens to a ticket is written on its order (contract section 5.6): it did not come
 * out (`print_failed`), it came out of another printer than its own (`print_rerouted`), or a
 * copy was printed on request (`reprinted`). The server learns, with the rest of the order,
 * that the kitchen got something late, somewhere else or twice.
 *
 * The screen that prints only has to say which order the ticket belongs to:
 *
 *   printing.print({
 *     ticket,
 *     route: { to: 'station', stationId },
 *     source: ticketSource({ orderId, staffId, ticket: 'kitchen', stationId, lineIds }),
 *   });
 *
 * A job with no such source (the test page, the cash drawer) leaves no trace.
 */
export interface TicketSource {
  orderId: string;
  /** Who asked for the ticket: what happens to it is written in their name. */
  staffId: string;
  ticket: TicketKind;
  /** The station of a kitchen ticket. */
  stationId?: string;
  /** The lines on a kitchen ticket. */
  lineIds?: readonly string[];
  /** The check of a bill or a receipt, when it was for one check of a split. */
  checkId?: string;
}

const KINDS: readonly string[] = ['kitchen', 'precheck', 'receipt'] satisfies TicketKind[];

/** A `TicketSource` as `PrintRequest.source` carries it: text only, kept with the job. */
export function ticketSource(source: TicketSource): Record<string, string> {
  return {
    orderId: source.orderId,
    staffId: source.staffId,
    ticket: source.ticket,
    ...(source.stationId === undefined ? {} : { stationId: source.stationId }),
    ...(source.lineIds === undefined || source.lineIds.length === 0
      ? {}
      : { lineIds: source.lineIds.join(',') }),
    ...(source.checkId === undefined ? {} : { checkId: source.checkId }),
  };
}

/** Reads it back. Null for a job that is not the ticket of an order. */
export function readTicketSource(source: PrintJob['source']): TicketSource | null {
  if (source === null) return null;
  const { orderId, staffId, ticket, stationId, lineIds, checkId } = source;
  if (orderId === undefined || staffId === undefined || ticket === undefined) return null;
  if (!KINDS.includes(ticket)) return null;
  return {
    orderId,
    staffId,
    ticket: ticket as TicketKind,
    ...(stationId === undefined ? {} : { stationId }),
    ...(lineIds === undefined ? {} : { lineIds: lineIds.split(',').filter(Boolean) }),
    ...(checkId === undefined ? {} : { checkId }),
  };
}

export type TicketTrailKind = 'print_failed' | 'print_rerouted' | 'reprinted';

/** Writes one event on an order, in the name of a staff member: the local store's command. */
export type RecordTicket = (
  staffId: string,
  orderId: string,
  kind: TicketTrailKind,
  what: TicketEvent,
) => Promise<unknown>;

/** The contract's words for why a ticket did not print, where the queue has its own. */
const REASONS: Readonly<Record<string, string>> = {
  unreachable: 'offline',
  refused: 'offline',
  closed: 'offline',
  no_printer: 'no_printer',
};

/** What a settled job means for its order's trail, or null when it means nothing. */
export function trailOf(
  job: PrintJob,
  jobs: readonly PrintJob[],
  config: PrintingConfig,
): { source: TicketSource; kind: TicketTrailKind; what: TicketEvent } | null {
  const source = readTicketSource(job.source);
  if (source === null) return null;
  const ticket: TicketEvent = {
    ticket: source.ticket,
    stationId: source.stationId ?? null,
    lineIds: source.lineIds ?? [],
    checkId: source.checkId ?? null,
    printer: job.printerName,
  };
  if (needsAttention(job)) {
    const cause = job.cause ?? 'failed';
    return { source, kind: 'print_failed', what: { ...ticket, reason: REASONS[cause] ?? cause } };
  }
  if (!isDone(job)) return null; // discarded by a person: nothing happened to the ticket
  if (job.ticket.copy === true) return { source, kind: 'reprinted', what: ticket };
  // Where it was first asked to go: a failed job sent again somewhere else is a new job.
  const first = jobs.find((each) => each.id === job.copyOf) ?? job;
  const own = printerFor(config, first.route);
  if (own === null || job.printerId === null || own.id === job.printerId) return null;
  return { source, kind: 'print_rerouted', what: { ...ticket, fromPrinter: own.name } };
}

/**
 * Follows the queue and writes what happens to each order's tickets. A ticket whose order is
 * no longer on the device (an old job, settled days later) is let go: the trail is a help,
 * and never a reason for printing to fail.
 */
export function followTickets(
  queue: PrintQueue,
  getConfig: () => PrintingConfig,
  record: RecordTicket,
): () => void {
  return queue.onSettled((job) => {
    const trail = trailOf(job, queue.getState(), getConfig());
    if (trail === null) return;
    const { source, kind, what } = trail;
    void record(source.staffId, source.orderId, kind, what).catch(() => undefined);
  });
}
