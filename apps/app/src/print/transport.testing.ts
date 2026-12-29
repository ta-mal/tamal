import type { PrinterStatus } from '@tamal/escpos';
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
 * queued in `next`. It also says how it is (`status`, #1972): untouched, a printer with nothing
 * wrong; set it to paper out, cover open or offline to see the POS say why. Tests (and the
 * browser tests, through `window.tamalPrinterTransport`) use it so nothing needs a printer.
 */
export function createFakeTransport(): PrinterTransport & {
  sent: SentJob[];
  next: PrintOutcome[];
  status: PrinterStatus;
} {
  const fake = {
    sent: [] as SentJob[],
    next: [] as PrintOutcome[],
    status: {
      online: true,
      coverOpen: false,
      paperOut: false,
      paperLow: false,
      fault: null,
    } as PrinterStatus,
    send: (request: SentJob): Promise<PrintOutcome> => {
      const outcome = fake.next.shift() ?? { ok: true };
      if (outcome.ok) fake.sent.push(request);
      return Promise.resolve(outcome);
    },
    readStatus: (): Promise<PrinterStatus | null> => Promise.resolve(fake.status),
  };
  return fake;
}
