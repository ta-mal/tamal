import type { LocalDb } from '../../db/types';
import type { PrinterTransport } from '../types';

/** A browser: no shell at all. It cannot print, and its database is the WebAssembly SQLite. */

/** Thrown where printing cannot work at all, as opposed to a printer that did not answer. */
export class PrintUnavailableError extends Error {}

export const webPrinter: PrinterTransport = {
  isAvailable: false,
  send() {
    // By design of the web platform: a page cannot open a raw socket.
    return Promise.reject(
      new PrintUnavailableError('A browser cannot open a connection to a printer.'),
    );
  },
};

export async function openWebDatabase(): Promise<LocalDb> {
  return (await import('../../db/drivers/wasm')).openWasmDb();
}
