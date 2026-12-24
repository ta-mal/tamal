import { useMemo, useSyncExternalStore } from 'react';
import {
  browserKeyValue,
  createPrinterConfigStore,
  printerFor,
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

/**
 * TM-1451: would a comanda of this station come out on this device? The same choice the routing
 * driver makes when it prints (browser dialog, else the shell's own driver, else a printer
 * assigned to the station), asked before the tap so "Enviar" can say it.
 */
export function stationPrints(
  stationId: string,
  config: PrintingConfig = printConfig.getState(),
  settings: BrowserPrintSettings = browserPrint.getState(),
): boolean {
  const transport = currentTransport();
  const fallback = typeof window === 'undefined' ? undefined : window.tamalPrinter;
  if (transport === null && fallback === undefined && settings.enabled) {
    return !settings.skipStations.includes(stationId);
  }
  if (config.printers.length === 0) return fallback !== undefined;
  return transport !== null && printerFor(config, { to: 'station', stationId }) !== null;
}

/** `stationPrints`, a new function whenever the printers or the browser's settings change. */
export function useStationPrints(): (stationId: string) => boolean {
  const config = usePrintConfig();
  const settings = useBrowserPrint();
  return useMemo(
    () => (stationId: string) => stationPrints(stationId, config, settings),
    [config, settings],
  );
}

export function usePrintConfig(): PrintingConfig {
  return useSyncExternalStore(printConfig.subscribe, printConfig.getState);
}

export function usePrintJobs(): readonly HeldJob[] {
  return useSyncExternalStore(printQueue.subscribe, printQueue.jobs);
}
