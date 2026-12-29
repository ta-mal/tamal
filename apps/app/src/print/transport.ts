import type { PrinterStatus } from '@tamal/escpos';
import type { PrintOutcome } from './queue';

/**
 * The last step: bytes to a network printer. A browser cannot open a raw TCP connection, so the
 * real one comes from the native shell (check H2: Capacitor on the tablets). The shell sets
 * `window.tamalPrinterTransport` before the app starts; a browser has none, and says so.
 *
 * The contract with the shell: `send` answers only when the printer has the job (or why it did
 * not), never throws for a printer that does not answer, and skips a `jobId` it already sent
 * (a retry after a late answer must not pulse the cash drawer twice).
 *
 * TODO: #167 the shell, not this app, decides which addresses it may open: the app accepts any
 * IPv4 address or host name a manager types, so the shell must refuse loopback, link-local and
 * public addresses (a printer is on the restaurant's own network) and install this object as a
 * property page scripts cannot overwrite.
 */
export interface PrinterTransport {
  send(request: {
    host: string;
    port: number;
    /** What the printer receives, already in its own commands. */
    bytes: Uint8Array;
    /** Made on the device; the same job keeps its id when it is tried again. */
    jobId: string;
  }): Promise<PrintOutcome>;
  /**
   * #1073: whether the printer would take a job now, sending nothing (the shell opens and
   * closes the connection, or reads the printer's status). Optional: a shell that cannot tell
   * leaves it out, and the pre-check goes on as before.
   */
  check?(request: { host: string; port: number }): Promise<PrintOutcome>;
  /**
   * #1972: what the printer says about itself (`DLE EOT` or the Star status, see
   * `@tamal/escpos` `status.ts`), asked before a job so the POS does not print into a printer
   * with no paper or its cover open. `null`, or a field left null, means the printer did not
   * say: that is not a problem. Optional: a shell that cannot read it leaves it out.
   */
  readStatus?(request: { host: string; port: number }): Promise<PrinterStatus | null>;
}

declare global {
  interface Window {
    /** Set by the native shell (or a test) before the app starts. */
    tamalPrinterTransport?: PrinterTransport;
  }
}

/** The shell's transport, or null in a browser. */
export function currentTransport(): PrinterTransport | null {
  return typeof window === 'undefined' ? null : (window.tamalPrinterTransport ?? null);
}
