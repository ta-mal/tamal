import type { LocalDb } from '../../db/types';
import { toPrinterError } from '../printerError';
import type { Haptics, PrinterConnection, PrinterTransport, SecretStore } from '../types';

/**
 * macOS and Windows: the Tauri shell. With `db/drivers/tauri.ts`, the only code that talks to
 * Tauri. Its package is imported when first used, so no other shell downloads it.
 */

/**
 * The system's own credential store (#141): the login Keychain on a Mac, the Credential
 * Manager on Windows (`src-tauri/native/src/secrets.rs`). `secret_get` answers null for a
 * value that is not there and fails when the store could not be read.
 */
export const tauriSecrets: SecretStore = {
  isProtected: true,
  storage: 'credentialStore',
  async get(key) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string | null>('secret_get', { key });
  },
  async set(key, value) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('secret_set', { key, value });
  },
  async remove(key) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('secret_remove', { key });
  },
};

/** A computer does not vibrate. The screen says everything in words anyway. */
export const tauriHaptics: Haptics = {
  isAvailable: false,
  error: () => undefined,
  success: () => undefined,
};

export const tauriPrinter: PrinterTransport = {
  isAvailable: true,
  kinds: ['tcp'],
  async send(address, bytes, timeoutMs) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<number>('print_tcp', { ...address, data: Array.from(bytes), timeoutMs });
  },
  async connect(target, timeoutMs): Promise<PrinterConnection> {
    const { invoke } = await import('@tauri-apps/api/core');
    // The native side answers a failure with `{ code, message }` (connection.rs).
    const call = <T>(command: string, args: Record<string, unknown>): Promise<T> =>
      invoke<T>(command, args).catch((error: unknown) => {
        throw toPrinterError(error);
      });
    const id = await call<number>('printer_open', {
      host: target.host,
      port: target.port,
      timeoutMs,
    });
    return {
      async write(bytes, writeTimeoutMs) {
        await call<number>('printer_write', {
          id,
          data: Array.from(bytes),
          timeoutMs: writeTimeoutMs,
        });
      },
      async read(maxBytes, readTimeoutMs) {
        const data = await call<number[]>('printer_read', {
          id,
          maxBytes,
          timeoutMs: readTimeoutMs,
        });
        return Uint8Array.from(data);
      },
      async close() {
        await invoke('printer_close', { id }).catch(() => undefined);
      },
    };
  },
};

export async function openTauriDatabase(): Promise<LocalDb> {
  return (await import('../../db/drivers/tauri')).openTauriDb();
}
