import { useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import type { PrintingConfig } from './config';
import type { PrinterHealth, PrintJob } from './queue';
import type { Printing } from './service';

/** Printing for a component: `const printing = usePrinting()`. */
export function usePrinting(): Printing {
  return useServices().printing;
}

/** Every print job of this device, oldest first. The component renders again when one changes. */
export function usePrintJobs(): readonly PrintJob[] {
  const { queue } = usePrinting();
  return useSyncExternalStore(queue.subscribe, queue.getState);
}

/** What is known about each printer, by its id. */
export function usePrinterHealth(): Readonly<Record<string, PrinterHealth>> {
  const { queue } = usePrinting();
  return useSyncExternalStore(queue.subscribe, queue.getHealth);
}

/** The printers of this device and what each one prints. */
export function usePrinterConfig(): PrintingConfig {
  const { config } = usePrinting();
  return useSyncExternalStore(config.subscribe, config.getState);
}
