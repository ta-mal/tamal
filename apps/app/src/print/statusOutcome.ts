import { type PrinterStatus, problemOf } from '@tamal/escpos';
import type { PrintOutcome } from './queue';
import type { PrinterTransport } from './transport';

/**
 * #1972: what a printer's own status means for a job. Paper out and cover open are said as
 * such; a fault or an offline printer is `offline` (the POS has no word for a cutter jam).
 * A status with nothing wrong, or one the printer did not give, is ok.
 */
export function outcomeOfStatus(status: PrinterStatus | null): PrintOutcome {
  if (status === null) return { ok: true };
  const problem = problemOf(status);
  if (problem === null) return { ok: true };
  if (problem === 'paper_out' || problem === 'cover_open') return { ok: false, reason: problem };
  return { ok: false, reason: 'offline' };
}

/**
 * Asks the printer how it is, when the shell can tell. A shell that cannot, or a read that
 * fails, never blocks a job: the job goes out as before.
 */
export async function readOutcome(
  transport: PrinterTransport,
  printer: { host: string; port: number },
): Promise<PrintOutcome> {
  if (transport.readStatus === undefined) return { ok: true };
  try {
    return outcomeOfStatus(await transport.readStatus({ host: printer.host, port: printer.port }));
  } catch {
    return { ok: true };
  }
}
