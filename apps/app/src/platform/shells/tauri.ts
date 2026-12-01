import type { LocalDb } from '../../db/types';
import type { PrinterTransport } from '../types';

/**
 * macOS and Windows: the Tauri shell. With `db/drivers/tauri.ts`, the only code that talks to
 * Tauri. Its package is imported when first used, so no other shell downloads it.
 */

export const tauriPrinter: PrinterTransport = {
  isAvailable: true,
  async send(address, bytes, timeoutMs) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<number>('print_tcp', { ...address, data: Array.from(bytes), timeoutMs });
  },
};

export async function openTauriDatabase(): Promise<LocalDb> {
  return (await import('../../db/drivers/tauri')).openTauriDb();
}
