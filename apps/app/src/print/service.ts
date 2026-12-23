import { useSyncExternalStore } from 'react';
import {
  browserKeyValue,
  createPrinterConfigStore,
  type PrintingConfig,
  type PrinterConfigStore,
} from './config';
import { newIdempotencyKey } from '@tamal/api-client';
import { testTicket } from '@tamal/tickets';
import { PAPER_COLUMNS } from './browserLayout';
import { pageBrowserDriver } from './browserPrint';
import type { PrintOutcome } from './queue';
import {
  type BrowserPrintSettings,
  type BrowserPrintStore,
  createBrowserPrintStore,
} from './browserConfig';
import { createPrintQueue, type HeldJob, type PrintQueue } from './jobQueue';
import { currentPrintDriver, setPrintDriver } from './queue';
import { createRoutingDriver } from './routing';
import { currentTransport } from './transport';

/**
 * The printing of this device, built once: the printers and their assignments, the routing
 * driver the POS prints through, and the queue of tickets nobody waits on. `installPrinting`
 * plugs the driver into the POS's seam (`queue.ts`); the app calls it at start.
 */

const kv = browserKeyValue();

export const printConfig: PrinterConfigStore = createPrinterConfigStore(kv);

export const browserPrint: BrowserPrintStore = createBrowserPrintStore(kv);

const browserDriver = pageBrowserDriver(browserPrint.getState);

const routing = createRoutingDriver({
  browser: () => (browserPrint.getState().enabled ? browserDriver : undefined),
  config: printConfig.getState,
  transport: currentTransport,
  fallback: () => (typeof window === 'undefined' ? undefined : window.tamalPrinter),
});

export const printQueue: PrintQueue = createPrintQueue({
  driver: currentPrintDriver,
  store: kv,
});

/** The tablet left its location: nothing of its printers or its tickets stays. */
export function forgetPrinting(): void {
  printQueue.clear();
  printConfig.clear();
  browserPrint.clear();
}

/** "Probar impresión" of the browser: the test page through the print dialog, whatever the settings. */
export function printBrowserTest(name: string): Promise<PrintOutcome> {
  const driver = pageBrowserDriver(() => ({
    ...browserPrint.getState(),
    enabled: true,
    bill: true,
  }));
  const ticket = testTicket({
    printerName: name,
    settings: 'Navegador · 80 mm · 42 columnas',
    columns: PAPER_COLUMNS,
    printedAt: new Date().toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return driver.print({
    id: `test:browser:${newIdempotencyKey()}`,
    stationId: 'test',
    stationName: name,
    document: 'report',
    ticket,
  });
}

export function useBrowserPrint(): BrowserPrintSettings {
  return useSyncExternalStore(browserPrint.subscribe, browserPrint.getState);
}

export function installPrinting(): void {
  setPrintDriver(routing);
}

export function usePrintConfig(): PrintingConfig {
  return useSyncExternalStore(printConfig.subscribe, printConfig.getState);
}

export function usePrintJobs(): readonly HeldJob[] {
  return useSyncExternalStore(printQueue.subscribe, printQueue.jobs);
}
