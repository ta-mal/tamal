import type { PrintOutcome } from './queue';
import type { PrinterTransport } from './transport';

export interface SentJob {
  host: string;
  port: number;
  bytes: Uint8Array;
  jobId: string;
}

/**
 * A printer that is a program: it records what it was sent and answers ok, or the next outcome
 * queued in `next`. Tests (and the browser tests, through `window.tamalPrinterTransport`) use it
 * so nothing needs a printer.
 */
export function createFakeTransport(): PrinterTransport & {
  sent: SentJob[];
  next: PrintOutcome[];
} {
  const fake = {
    sent: [] as SentJob[],
    next: [] as PrintOutcome[],
    send: (request: SentJob): Promise<PrintOutcome> => {
      const outcome = fake.next.shift() ?? { ok: true };
      if (outcome.ok) fake.sent.push(request);
      return Promise.resolve(outcome);
    },
  };
  return fake;
}
