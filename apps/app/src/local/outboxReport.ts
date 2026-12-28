import type { OutboxCounts } from './outbox';

/**
 * #1927 (proposed, "tablets-al-dia"; contract section 9 since v0.47.0): what a pull tells the
 * server of this device's outbox. `count` is the orders, shifts and cash movements of this
 * location still on their way (a refused one is not: it waits for a person, not for the network);
 * `oldestAt` is when the oldest of them was made, by the device's clock, and only when some wait.
 * The server keeps the latest per device: a manager's "¿todo al día?" on another tablet reads it,
 * and so does the QR checkout's freshness gate.
 */
export interface OutboxReport {
  count: number;
  oldestAt: string | null;
}

export function outboxReport(counts: OutboxCounts): OutboxReport {
  const count = counts.waiting + counts.cashWaiting;
  const oldestAt =
    count > 0 && counts.oldestQueuedAt !== null
      ? new Date(counts.oldestQueuedAt).toISOString()
      : null;
  return { count, oldestAt };
}

/** The pull's query parameters for a report (none without one). */
export function outboxQuery(report: OutboxReport | undefined): {
  outbox_count?: number;
  outbox_oldest_at?: string;
} {
  if (report === undefined) return {};
  return {
    outbox_count: report.count,
    ...(report.oldestAt === null ? {} : { outbox_oldest_at: report.oldestAt }),
  };
}
