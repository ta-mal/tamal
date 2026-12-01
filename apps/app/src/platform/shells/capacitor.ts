import type { LocalDb } from '../../db/types';
import { toPrinterError } from '../printerError';
import type { PrinterConnection, PrinterTransport } from '../types';

/**
 * iOS and Android: the Capacitor shell. Printing goes through our own plugin
 * (`packages/capacitor-printer`), the database through `db/drivers/capacitor.ts`.
 */

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export const capacitorPrinter: PrinterTransport = {
  isAvailable: true,
  kinds: ['tcp'],
  async send(address, bytes, timeoutMs) {
    const { TamalPrinter } = await import('@tamal/capacitor-printer');
    // The Capacitor bridge carries JSON, so the bytes travel as base64.
    const result = await TamalPrinter.sendTcp({ ...address, data: toBase64(bytes), timeoutMs });
    return result.bytesSent;
  },
  async connect(target, timeoutMs): Promise<PrinterConnection> {
    const { TamalPrinter } = await import('@tamal/capacitor-printer');
    const { id } = await TamalPrinter.open({
      host: target.host,
      port: target.port,
      timeoutMs,
    }).catch((error: unknown) => {
      throw toPrinterError(error);
    });
    return {
      async write(bytes, writeTimeoutMs) {
        await TamalPrinter.write({ id, data: toBase64(bytes), timeoutMs: writeTimeoutMs }).catch(
          (error: unknown) => {
            throw toPrinterError(error);
          },
        );
      },
      async read(maxBytes, readTimeoutMs) {
        const { data } = await TamalPrinter.read({ id, maxBytes, timeoutMs: readTimeoutMs }).catch(
          (error: unknown) => {
            throw toPrinterError(error);
          },
        );
        return fromBase64(data);
      },
      async close() {
        await TamalPrinter.close({ id }).catch(() => undefined);
      },
    };
  },
};

export async function openCapacitorDatabase(kind: 'ios' | 'android'): Promise<LocalDb> {
  return (await import('../../db/drivers/capacitor')).openCapacitorDb(kind);
}
