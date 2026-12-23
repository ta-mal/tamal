import { ticketElement } from './browserLayout';
import type { BrowserPrintSettings } from './browserConfig';
import type { PrintDriver, PrintJob, PrintOutcome } from './queue';

/**
 * The print driver of a browser (TM-1406): a ticket is laid out as a page of its own and the
 * browser's print dialog is opened for it (`window.print()`). With Chrome started with
 * `--kiosk-printing` the dialog is skipped and the page goes to the computer's default printer.
 *
 * The browser never says whether paper came out, so a job that reached `print()` answers `ok`
 * (a comanda answers `ok` when it is handed over, see `COMBINE_MS`).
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

/**
 * The comandas of one "Enviar" (a station after the other, each asked for after the one before
 * answered) are held this long and printed as ONE print job, a page per station (#1428): one
 * dialog and one tap instead of one per station. Longer than the gap between two stations of
 * a send, short enough for the dialog to be there when the waiter looks up.
 */
export const COMBINE_MS = 800;

/** The driver of the browser; `flush` prints what is being held at once (tests, and the bill). */
export type BrowserDriver = PrintDriver & { flush: () => Promise<void> };

export function createBrowserDriver(deps: BrowserDriverDeps): BrowserDriver {
  const printed: string[] = [];
  // One print job at a time: its tickets are mounted, printed and removed before the next.
  let chain: Promise<unknown> = Promise.resolve();
  // The comandas waiting for the rest of their send, and the count that tells the last arrival.
  let held: PrintJob[] = [];
  let arrivals = 0;

  async function printNow(jobs: readonly PrintJob[]): Promise<PrintOutcome> {
    const doc = deps.doc();
    if (doc === undefined) return NO_PRINTER;
    doc.getElementById(PRINT_ROOT_ID)?.remove();
    const root = doc.createElement('div');
    root.id = PRINT_ROOT_ID;
    // Each ticket is a page of its own (`browserPrint.css` breaks the page between them).
    for (const job of jobs) root.appendChild(ticketElement(doc, job.ticket));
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
    for (const job of jobs) printed.push(job.id);
    while (printed.length > REMEMBERED) printed.shift();
    // A call that took long was a dialog somebody answered (the box was ticked by mistake, or
    // the browser ignores the flag): no pause, or the queue's 15 s limit could read it as late.
    if (deps.settings().silent && Date.now() - started < DIALOG_SECONDS_MS) {
      await deps.wait(SILENT_GAP_MS);
    }
    return { ok: true };
  }

  function printJobs(jobs: readonly PrintJob[]): Promise<PrintOutcome> {
    const run = chain.then(() => printNow(jobs));
    chain = run.catch(() => undefined);
    return run;
  }

  /** Prints the held comandas as one job. */
  function flush(): Promise<void> {
    const jobs = held;
    held = [];
    if (jobs.length === 0) return chain.then(() => undefined);
    return printJobs(jobs).then(
      () => undefined,
      () => undefined,
    );
  }

  return {
    ready: () => Promise.resolve(deps.settings().enabled ? { ok: true } : NO_PRINTER),
    flush,
    print(job) {
      if (!printsHere(deps.settings(), job)) return Promise.resolve(NO_PRINTER);
      // A job that already went out, or is held for the page, is not printed again (a retry
      // after a late answer).
      if (printed.includes(job.id) || held.some((each) => each.id === job.id)) {
        return Promise.resolve({ ok: true });
      }
      // The bill, a receipt or a test page is somebody waiting at the screen: now, after the
      // comandas that are held.
      if (job.document !== undefined) {
        const jobs = [...held, job];
        held = [];
        return printJobs(jobs);
      }
      // A comanda waits for the other stations of its send; the browser never says whether
      // paper came out, so it is answered as handed over, as a printed one was (see the top).
      // TODO: a reload inside the 0.8 s window drops the held comandas; they are already
      // answered `ok`. Print them on `pagehide` if that ever shows up in the field.
      held.push(job);
      arrivals += 1;
      const mine = arrivals;
      void deps.wait(COMBINE_MS).then(() => {
        if (mine === arrivals) void flush();
      });
      return Promise.resolve({ ok: true });
    },
  };
}

/** The driver on the real page. */
export function pageBrowserDriver(settings: () => BrowserPrintSettings): BrowserDriver {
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
