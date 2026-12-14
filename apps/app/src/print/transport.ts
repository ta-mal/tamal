import type { PrintOutcome } from './queue';

/**
 * The last step: bytes to a network printer. A browser cannot open a raw TCP connection, so the
 * real one comes from the native shell (check H2: Capacitor on the tablets). The shell sets
 * `window.tamalPrinterTransport` before the app starts; a browser has none, and says so.
 *
 * The contract with the shell: `send` answers only when the printer has the job (or why it did
 * not), never throws for a printer that does not answer, and skips a `jobId` it already sent
 * (a retry after a late answer must not pulse the cash drawer twice).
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
