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
  /**
   * Made on the device, so a driver that gets a job twice can tell: a driver skips a job id it
   * already printed (a retry after a late answer must not pulse the cash drawer twice).
   */
  id: string;
  /** The station the ticket is for: the printer behind it is the device's setting. */
  stationId: string;
  stationName: string;
  /**
   * #1038: the id of the device's printer to use instead of the one behind the station (a
   * ticket the waiter sent to another printer because its own did not answer).
   */
  printerId?: string;
  /**
   * What the customer is handed, for the receipt printer of the device (`stationId` is then
   * `cashier`). Left out: a ticket of a station.
   * TODO: #167 let a device choose which printer prints the bill and the receipt.
   */
  document?: 'bill' | 'receipt' | 'report';
  ticket: Ticket;
}

export interface PrintDriver {
  /** Answers when the printer has the job, or why it did not. Never throws for a printer that does not answer. */
  print(job: PrintJob): Promise<PrintOutcome>;
  /**
   * #1073: whether the printer would take a job now, without printing. Asked before the
   * pre-check makes a pay link, so an offline printer does not end the QR already on the table.
   * Left out: the driver cannot tell, and the pre-check goes on as before.
   */
  ready?(): Promise<PrintOutcome>;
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

/** How long a printer may take to answer before the POS stops waiting for it. */
export const PRINT_TIMEOUT_MS = 15_000;

/**
 * A driver that fails or answers nonsense is a printer that did not answer, and one that never
 * answers is a `timeout`: the POS runs its commands one at a time, so a printer that stalls
 * must not hold every table of the tablet behind it.
 */
function guarded(driver: PrintDriver, timeoutMs: number): PrintDriver {
  const probe = driver.ready?.bind(driver);
  return {
    // #1073: the same guard for "would you take a job now": no answer is a timeout.
    ...(probe === undefined
      ? {}
      : {
          ready: async (): Promise<PrintOutcome> => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<PrintOutcome>((resolve) => {
              timer = setTimeout(() => {
                resolve({ ok: false, reason: 'timeout' });
              }, timeoutMs);
            });
            try {
              const outcome = await Promise.race([probe(), late]);
              if (outcome.ok) return { ok: true };
              return {
                ok: false,
                reason: REASONS.includes(outcome.reason) ? outcome.reason : 'offline',
              };
            } catch {
              return { ok: false, reason: 'offline' };
            } finally {
              clearTimeout(timer);
            }
          },
        }),
    print: async (job) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<PrintOutcome>((resolve) => {
        timer = setTimeout(() => {
          resolve({ ok: false, reason: 'timeout' });
        }, timeoutMs);
      });
      try {
        const outcome = await Promise.race([driver.print(job), late]);
        if (outcome.ok) return { ok: true };
        return { ok: false, reason: REASONS.includes(outcome.reason) ? outcome.reason : 'offline' };
      } catch {
        return { ok: false, reason: 'offline' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** The driver in use: the one set, else the shell's, else one that says there is no printer. */
export function currentPrintDriver(timeoutMs: number = PRINT_TIMEOUT_MS): PrintDriver {
  const found = installed ?? (typeof window === 'undefined' ? undefined : window.tamalPrinter);
  return found === undefined
    ? {
        print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
        ready: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
      }
    : guarded(found, timeoutMs);
}
