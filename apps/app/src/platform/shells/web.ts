import type { LocalDb } from '../../db/types';
import { PrintUnavailableError } from '../printerError';
import type { PrinterTransport } from '../types';

/**
 * A browser: no shell at all. It cannot reach a printer (a web page cannot open a raw
 * socket, by design of the web platform), and its database is the WebAssembly SQLite.
 * What a browser can do instead is print the on-screen ticket through the system's own
 * print dialog: `printing/systemPrint.ts`.
 */

const unavailable = () =>
  Promise.reject(new PrintUnavailableError('A browser cannot open a connection to a printer.'));

export const webPrinter: PrinterTransport = {
  isAvailable: false,
  kinds: [],
  send: unavailable,
  connect: unavailable,
};

export async function openWebDatabase(): Promise<LocalDb> {
  return (await import('../../db/drivers/wasm')).openWasmDb();
}
