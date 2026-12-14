import { useSyncExternalStore } from 'react';
import {
  browserKeyValue,
  createPrinterConfigStore,
  type PrintingConfig,
  type PrinterConfigStore,
} from './config';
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

const routing = createRoutingDriver({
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
