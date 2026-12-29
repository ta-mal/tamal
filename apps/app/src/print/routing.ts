import { newIdempotencyKey } from '@tamal/api-client';
import { encodeTicket, resolveProfile } from '@tamal/escpos';
import { testTicket } from '@tamal/tickets';
import { type PrinterConfig, type PrintingConfig, printerFor } from './config';
import type { PrintDriver, PrintJob, PrintOutcome } from './queue';
import { readOutcome } from './statusOutcome';
import type { PrinterTransport } from './transport';

/**
 * The print driver of the POS: it finds the printer a ticket is for on this device, lays the
 * ticket out for that printer's paper, encodes it in that printer's commands and hands the bytes
 * to the transport. It plugs into the seam `queue.ts` defines (`setPrintDriver`).
 *
 * - A station's ticket goes to the printer assigned to that station; the bill, the receipt and
 *   the shift report (`job.document`) go to the receipts printer ("cuenta").
 * - A job with no printer set up for it is `no_printer`, and nothing is sent.
 * - A device with no printer configured at all keeps working with a shell that still sets
 *   `window.tamalPrinter` (`fallback`).
 * - A job id that went out is not sent again: a retry after a late answer must not print the
 *   ticket, or pulse the cash drawer, twice.
 */

const REMEMBERED = 200;

export interface RoutingDeps {
  config: () => PrintingConfig;
  /** Null in a browser: it cannot reach a printer. */
  transport: () => PrinterTransport | null;
  /** The shell's own driver, for a device with no printer set up here. */
  fallback?: () => PrintDriver | undefined;
  /**
   * TM-1406: the browser's own print dialog. Used only where nothing else can print: no
   * transport from a shell, and no shell driver.
   */
  browser?: () => PrintDriver | undefined;
}

const NO_PRINTER: PrintOutcome = { ok: false, reason: 'no_printer' };

export function createRoutingDriver(deps: RoutingDeps): PrintDriver {
  const printed: string[] = [];
  const inBrowser = (): PrintDriver | undefined =>
    deps.transport() === null && deps.fallback?.() === undefined ? deps.browser?.() : undefined;
  return {
    /** #1073: would the receipts printer take the bill now? Nothing is printed or sent. */
    async ready(): Promise<PrintOutcome> {
      const browser = inBrowser();
      if (browser !== undefined) return (await browser.ready?.()) ?? { ok: true };
      const config = deps.config();
      if (config.printers.length === 0) {
        const fallback = deps.fallback?.();
        return (await fallback?.ready?.()) ?? (fallback === undefined ? NO_PRINTER : { ok: true });
      }
      const printer = printerFor(config, { to: 'receipts' });
      const transport = deps.transport();
      if (printer === null || transport === null) return NO_PRINTER;
      if (transport.check !== undefined) {
        try {
          const answer = await transport.check({ host: printer.host, port: printer.port });
          if (!answer.ok) return answer;
        } catch {
          return { ok: false, reason: 'offline' };
        }
      }
      return readOutcome(transport, printer);
    },
    async print(job: PrintJob): Promise<PrintOutcome> {
      const browser = inBrowser();
      if (browser !== undefined) return browser.print(job);
      const config = deps.config();
      if (config.printers.length === 0) {
        return (await deps.fallback?.()?.print(job)) ?? NO_PRINTER;
      }
      const printer = printerFor(
        config,
        job.printerId !== undefined
          ? { to: 'printer', printerId: job.printerId }
          : job.document === undefined
            ? { to: 'station', stationId: job.stationId }
            : { to: 'receipts' },
      );
      const transport = deps.transport();
      if (printer === null || transport === null) return NO_PRINTER;
      if (printed.includes(job.id)) return { ok: true };
      // #1972: ask the printer how it is first; a job is never sent into a printer that says
      // it has no paper or its cover open, and the answer names why.
      const status = await readOutcome(transport, printer);
      if (!status.ok) return status;
      const outcome = await deliver(printer, transport, job.id, job.ticket);
      if (outcome.ok) {
        printed.push(job.id);
        if (printed.length > REMEMBERED) printed.shift();
      }
      return outcome;
    },
  };
}

async function deliver(
  printer: PrinterConfig,
  transport: PrinterTransport,
  jobId: string,
  ticket: PrintJob['ticket'],
): Promise<PrintOutcome> {
  try {
    const bytes = encodeTicket(ticket, resolveProfile(printer.settings));
    return await transport.send({ host: printer.host, port: printer.port, bytes, jobId });
  } catch {
    return { ok: false, reason: 'offline' };
  }
}

/** "Prueba de impresión": the test page on one printer, whatever it is assigned to. */
export function sendTestPage(
  printer: PrinterConfig,
  transport: PrinterTransport,
  when: { now: string; timeZone: string },
): Promise<PrintOutcome> {
  const profile = resolveProfile(printer.settings);
  const ticket = testTicket({
    printerName: printer.name,
    settings: settingsLine(printer, profile.columns),
    columns: profile.columns,
    printedAt: when.now,
    timeZone: when.timeZone,
  });
  // Every test print is its own job: asking twice prints twice.
  return deliver(printer, transport, `test:${printer.id}:${newIdempotencyKey()}`, ticket);
}

const MODEL_NAME = {
  epson: 'Epson',
  'star-escpos': 'Star (ESC/POS)',
  'star-line': 'Star',
  generic: 'Genérica',
} as const;

/** "Epson · 80 mm · 42 columnas": how the printer is set, for the test page. */
export function settingsLine(printer: PrinterConfig, columns: number): string {
  return `${MODEL_NAME[printer.settings.model]} · ${String(printer.settings.paper)} mm · ${String(columns)} columnas`;
}
