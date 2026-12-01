import type { LocalDb } from '../../db/types';
import { toPrinterError } from '../printerError';
import type {
  Haptics,
  PrinterConnection,
  PrinterTransport,
  SecretStorageKind,
  SecretStore,
} from '../types';

/**
 * iOS and Android: the Capacitor shell. Printing goes through our own plugin
 * (`packages/capacitor-printer`), the database through `db/drivers/capacitor.ts`, and the
 * system's protected store and its haptics through `packages/capacitor-device`.
 */

/**
 * The Keychain on iOS, the Android Keystore on Android (#141). The native side answers a
 * missing value with null and rejects when the store itself could not be read; nothing here
 * turns one into the other.
 */
export function capacitorSecrets(storage: SecretStorageKind): SecretStore {
  // The plugin is taken out of its module inside each call and never handed back from an
  // `async` function: a Capacitor plugin answers to ANY name, also `then`, so a promise that
  // resolves to the plugin itself would call a native method "then" and wait for ever. (The
  // iOS simulator run found exactly that: the app sat on its first spinner.)
  return {
    isProtected: true,
    storage,
    async get(key) {
      const { TamalSecureStore } = await import('@tamal/capacitor-device');
      return (await TamalSecureStore.get({ key })).value;
    },
    async set(key, value) {
      const { TamalSecureStore } = await import('@tamal/capacitor-device');
      await TamalSecureStore.set({ key, value });
    },
    async remove(key) {
      const { TamalSecureStore } = await import('@tamal/capacitor-device');
      await TamalSecureStore.remove({ key });
    },
  };
}

export const capacitorHaptics: Haptics = {
  isAvailable: true,
  error() {
    void import('@tamal/capacitor-device')
      .then(({ TamalHaptics }) => TamalHaptics.error())
      .catch(() => undefined);
  },
  success() {
    void import('@tamal/capacitor-device')
      .then(({ TamalHaptics }) => TamalHaptics.success())
      .catch(() => undefined);
  },
};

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
