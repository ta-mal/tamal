import { type PrinterProfile, resolveProfile, type Ticket } from '@tamal/escpos';
import { testTicket } from '@tamal/tickets';
import type { Platform } from '../platform';
import { es } from '../strings';
import type { Toasts } from '../ui/toasts';
import {
  createPrinterConfigStore,
  type PrinterConfig,
  type PrinterConfigStore,
  type PrintRoute,
} from './config';
import type { DriverTimings } from './driver';
import {
  createPrefsQueueStore,
  createPrintQueue,
  type PrintJob,
  type PrintQueue,
  type PrintRequest,
} from './queue';
import { followTickets, type RecordTicket } from './trail';

/**
 * Printing, as the rest of the app sees it: `services.printing`.
 *
 *   const job = printing.print({ ticket, route: { to: 'station', stationId } });
 *   const settled = await printing.queue.whenSettled(job.id);
 *   if (settled.state === 'printed' || settled.state === 'sent') { ...mark the lines as sent }
 *
 * `print` never throws and never waits: the ticket becomes a job, and whatever happens to it
 * is a state of that job, which the person sees in the bar above every screen and in the
 * "Impresiones" sheet. A screen builds the ticket (`@tamal/tickets`) and says where it goes;
 * which printer that is on this device, how it is laid out and what to do when the printer
 * does not answer are decided here.
 */
export interface Printing {
  /** False in a browser, which cannot reach a printer. */
  readonly isAvailable: boolean;
  /** The printers of this device and what each one prints. */
  readonly config: PrinterConfigStore;
  readonly queue: PrintQueue;
  /** Whether the "Impresiones" sheet is open: anything can open it (a toast, a button). */
  readonly panel: JobsPanel;
  print: (request: PrintRequest) => PrintJob;
  /** Pulses the cash drawer of the receipts printer, without printing. */
  openDrawer: (route?: PrintRoute) => PrintJob;
  /** Prints the test page on one printer. */
  testPrint: (printer: PrinterConfig, now?: Date) => PrintJob;
  /** Starts what runs for the life of the app: the jobs saved by the last run carry on. */
  start: () => void;
}

export interface JobsPanel {
  getState: () => boolean;
  subscribe: (listener: () => void) => () => void;
  open: () => void;
  close: () => void;
}

function createJobsPanel(): JobsPanel {
  let isOpen = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (isOpen === next) return;
    isOpen = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => isOpen,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open: () => {
      set(true);
    },
    close: () => {
      set(false);
    },
  };
}

/** One line that says how a printer is set, for the test page and the list. */
export function describeProfile(profile: PrinterProfile): string {
  return es.printers.summary(es.printers.modelShort[profile.model], profile.paper, profile.columns);
}

export function drawerTicket(): Ticket {
  return {
    kind: 'drawer',
    title: es.printing.drawerTitle,
    blocks: [],
    openDrawer: true,
    cut: false,
    copyLabel: '',
  };
}

export interface PrintingOptions {
  platform: Pick<Platform, 'printer' | 'prefs'>;
  toasts: Toasts;
  timings?: Partial<DriverTimings>;
  /**
   * Writes what happened to an order's ticket on the order (`trail.ts`): a ticket that did
   * not print, went to another printer or was printed again. Left out: nothing is written.
   */
  recordTicket?: RecordTicket;
}

export function createPrinting({
  platform,
  toasts,
  timings,
  recordTicket,
}: PrintingOptions): Printing {
  const config = createPrinterConfigStore(platform.prefs);
  const panel = createJobsPanel();
  const queue = createPrintQueue({
    transport: platform.printer,
    getConfig: config.getState,
    store: createPrefsQueueStore(platform.prefs),
    ...(timings === undefined ? {} : { timings }),
  });

  if (recordTicket !== undefined) followTickets(queue, config.getState, recordTicket);

  // A ticket that did not print is said out loud, wherever the person is in the app.
  queue.onSettled((job) => {
    if (job.state !== 'failed' && job.state !== 'uncertain') return;
    // While the list is open the person is already looking at it.
    if (panel.getState()) return;
    toasts.show({
      text:
        job.state === 'failed'
          ? es.printing.toast(job.ticket.title)
          : es.printing.toastUncertain(job.ticket.title),
      tone: 'error',
      action: { label: es.printing.toastAction, run: panel.open },
    });
  });

  return {
    isAvailable: platform.printer.isAvailable,
    config,
    queue,
    panel,
    print: (request) => queue.enqueue(request),
    openDrawer: (route = { to: 'receipts' }) => queue.enqueue({ ticket: drawerTicket(), route }),
    testPrint(printer, now = new Date()) {
      const profile = resolveProfile(printer.settings);
      return queue.enqueue({
        ticket: testTicket({
          printerName: printer.name,
          settings: describeProfile(profile),
          columns: profile.columns,
          printedAt: now.toISOString(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
        route: { to: 'printer', printerId: printer.id },
      });
    },
    start: () => {
      queue.start();
    },
  };
}
