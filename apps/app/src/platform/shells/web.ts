import type { LocalDb } from '../../db/types';
import { PrintUnavailableError } from '../printerError';
import type { Haptics, PrinterTransport } from '../types';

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

/**
 * The Vibration API, where a browser has it (Chrome on Android; no iPhone, no desktop). The
 * patterns are short on purpose: two pulses for "refused", one for "worked".
 */
function vibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // A browser may refuse before the first tap. Nothing depends on it.
  }
}

export const webHaptics: Haptics = {
  isAvailable: typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function',
  error: () => {
    vibrate([40, 60, 40]);
  },
  success: () => {
    vibrate(20);
  },
};

export async function openWebDatabase(): Promise<LocalDb> {
  return (await import('../../db/drivers/wasm')).openWasmDb();
}
