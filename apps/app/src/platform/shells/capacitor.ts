import type { LocalDb } from '../../db/types';
import type { PrinterTransport } from '../types';

/**
 * iOS and Android: the Capacitor shell. Printing goes through our own plugin
 * (`packages/capacitor-printer`), the database through `db/drivers/capacitor.ts`.
 */

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export const capacitorPrinter: PrinterTransport = {
  isAvailable: true,
  async send(address, bytes, timeoutMs) {
    const { TamalPrinter } = await import('@tamal/capacitor-printer');
    // The Capacitor bridge carries JSON, so the bytes travel as base64.
    const result = await TamalPrinter.sendTcp({ ...address, data: toBase64(bytes), timeoutMs });
    return result.bytesSent;
  },
};

export async function openCapacitorDatabase(kind: 'ios' | 'android'): Promise<LocalDb> {
  return (await import('../../db/drivers/capacitor')).openCapacitorDb(kind);
}
