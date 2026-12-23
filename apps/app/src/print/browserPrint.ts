import { ticketElement } from './browserLayout';
import type { BrowserPrintSettings } from './browserConfig';
import type { PrintDriver, PrintJob, PrintOutcome } from './queue';

/**
 * The print driver of a browser (TM-1406): a ticket is laid out as a page of its own and the
 * browser's print dialog is opened for it (`window.print()`). With Chrome started with
 * `--kiosk-printing` the dialog is skipped and the page goes to the computer's default printer.
 *
 * The browser never says whether paper came out, so a job that reached `print()` answers `ok`.
 * The Cocina screen is the safety net for a ticket that did not come out.
 */

export const PRINT_ROOT_ID = 'tamal-print-root';
/** On the body while a ticket is printed: the page's print rules (`browserPrint.css`) key on it. */
export const PRINTING_CLASS = 'printing-ticket';

/** Pause between two tickets when the dialog is skipped, so the spooler takes them one by one. */
const SILENT_GAP_MS = 600;
const DIALOG_SECONDS_MS = 10_000;
const REMEMBERED = 200;
// TODO: #1409 `skipStations` is an opt-out list: a station added later prints on every enabled
// computer. And a browser whose `print()` returns before it has read the page (Safari, maybe
// Firefox) would print a blank page: only Chrome and Edge are checked.

export interface BrowserDriverDeps {
  settings: () => BrowserPrintSettings;
  /** The page to print from; undefined outside a browser. */
  doc: () => Document | undefined;
  print: () => void;
  wait: (ms: number) => Promise<void>;
}

const NO_PRINTER: PrintOutcome = { ok: false, reason: 'no_printer' };

/** Whether this computer prints this job, by what its settings say. */
export function printsHere(settings: BrowserPrintSettings, job: PrintJob): boolean {
  if (!settings.enabled) return false;
  if (job.document !== undefined) return settings.bill;
  return !settings.skipStations.includes(job.stationId);
}

export function createBrowserDriver(deps: BrowserDriverDeps): PrintDriver {
  const printed: string[] = [];
  // One ticket at a time: each is mounted, printed and removed before the next.
  let chain: Promise<unknown> = Promise.resolve();

  async function printNow(job: PrintJob): Promise<PrintOutcome> {
    const doc = deps.doc();
    if (doc === undefined) return NO_PRINTER;
    doc.getElementById(PRINT_ROOT_ID)?.remove();
    const root = doc.createElement('div');
    root.id = PRINT_ROOT_ID;
    root.appendChild(ticketElement(doc, job.ticket));
    doc.body.appendChild(root);
    // The print rules apply only now: other printed pages (the table QR sheet) are not touched.
    doc.body.classList.add(PRINTING_CLASS);
    const started = Date.now();
    try {
      deps.print();
    } catch {
      return { ok: false, reason: 'offline' };
    } finally {
      doc.body.classList.remove(PRINTING_CLASS);
      root.remove();
    }
    printed.push(job.id);
    if (printed.length > REMEMBERED) printed.shift();
    // A call that took long was a dialog somebody answered (the box was ticked by mistake, or
    // the browser ignores the flag): no pause, or the queue's 15 s limit could read it as late.
    if (deps.settings().silent && Date.now() - started < DIALOG_SECONDS_MS) {
      await deps.wait(SILENT_GAP_MS);
    }
    return { ok: true };
  }

  return {
    ready: () => Promise.resolve(deps.settings().enabled ? { ok: true } : NO_PRINTER),
    print(job) {
      if (!printsHere(deps.settings(), job)) return Promise.resolve(NO_PRINTER);
      // A job that already went out is not printed again (a retry after a late answer).
      if (printed.includes(job.id)) return Promise.resolve({ ok: true });
      const run = chain.then(() => printNow(job));
      chain = run.catch(() => undefined);
      return run;
    },
  };
}

/** The driver on the real page. */
export function pageBrowserDriver(settings: () => BrowserPrintSettings): PrintDriver {
  return createBrowserDriver({
    settings,
    doc: () => (typeof document === 'undefined' ? undefined : document),
    print: () => {
      window.print();
    },
    wait: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  });
}
