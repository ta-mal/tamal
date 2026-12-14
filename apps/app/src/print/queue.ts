import type { Ticket } from '@tamal/escpos';

/**
 * The seam between the POS and a printer. The POS renders a ticket (`@tamal/tickets`) and hands
 * it to a driver; the driver turns it into the bytes of its own printer (`@tamal/escpos`
 * `encodeTicket`, with the profile configured on that device, #167) and sends them. Real
 * printing needs the native shell (H2): the shell plugs its driver in with `setPrintDriver`, or
 * sets `window.tamalPrinter` before the app starts.
 *
 * A browser with no driver cannot print, and says so: `print` answers `no_printer`. The POS
 * never marks a line sent for a ticket that did not come out.
 */

/** Why a ticket did not come out, in a word. The first four are `print_failed`'s `reason` (contract 5.6). */
export type PrintFailure = 'paper_out' | 'offline' | 'cover_open' | 'timeout' | 'no_printer';

export type PrintOutcome = { ok: true } | { ok: false; reason: PrintFailure };

/** One ticket for one printer. */
export interface PrintJob {
  /** Made on the device, so a driver that gets a job twice can tell. */
  id: string;
  /** The station the ticket is for: the printer behind it is the device's setting. */
  stationId: string;
  stationName: string;
  ticket: Ticket;
}

export interface PrintDriver {
  /** Answers when the printer has the job, or why it did not. Never throws for a printer that does not answer. */
  print(job: PrintJob): Promise<PrintOutcome>;
}

declare global {
  interface Window {
    /** Set by the native shell (or a test) before the app starts. */
    tamalPrinter?: PrintDriver;
  }
}

const REASONS: readonly PrintFailure[] = [
  'paper_out',
  'offline',
  'cover_open',
  'timeout',
  'no_printer',
];

let installed: PrintDriver | null = null;

/** The shell's driver. `null` takes it away. */
export function setPrintDriver(driver: PrintDriver | null): void {
  installed = driver;
}

/** A driver that fails or answers nonsense is a printer that did not answer. */
function guarded(driver: PrintDriver): PrintDriver {
  return {
    print: async (job) => {
      try {
        const outcome = await driver.print(job);
        if (outcome.ok) return { ok: true };
        return { ok: false, reason: REASONS.includes(outcome.reason) ? outcome.reason : 'offline' };
      } catch {
        return { ok: false, reason: 'offline' };
      }
    },
  };
}

/** The driver in use: the one set, else the shell's, else one that says there is no printer. */
export function currentPrintDriver(): PrintDriver {
  const found = installed ?? (typeof window === 'undefined' ? undefined : window.tamalPrinter);
  return found === undefined
    ? { print: () => Promise.resolve({ ok: false, reason: 'no_printer' }) }
    : guarded(found);
}
