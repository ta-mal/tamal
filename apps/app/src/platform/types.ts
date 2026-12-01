import type { LocalDb } from '../db/types';

/**
 * Everything the app asks of the shell it runs in, as one interface.
 *
 * Screens and modules only know this file. What is different on a phone, on a desktop and in
 * a browser lives in `shells/` (and in `db/drivers/`), so replacing a shell (Tauri by
 * Electron, say) means writing one new file there and nothing else. ESLint refuses an import
 * of a shell's package anywhere outside those two folders.
 */

/** The shell the web app is running in. */
export type PlatformKind = 'ios' | 'android' | 'desktop' | 'web';

export interface AppInfo {
  name: string;
  /** The app's version, as in `package.json`. Sent to the API as `X-Tamal-App-Version`. */
  version: string;
}

/**
 * Small values kept on the device that are not secret and not business data: the theme, the
 * printer's address. Losing them costs nothing. Business data lives in the local database.
 */
export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/**
 * Where tokens live: the session of a login (#140) and the device token of a paired POS
 * (#141). On a phone this must be the Keychain or the Keystore, on a desktop the system's
 * credential store. Asynchronous because those are reached through a native bridge.
 */
export interface SecretStore {
  /**
   * False while the values are only as safe as the webview's own storage. True once a shell
   * keeps them in the system's protected store. Nothing sensitive may be saved while false.
   */
  readonly isProtected: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface PrinterAddress {
  host: string;
  port: number;
}

/** Sends the bytes of a print job to a network printer (raw TCP, usually port 9100). */
export interface PrinterTransport {
  /** False where no connection to a printer can be opened at all: a browser. */
  readonly isAvailable: boolean;
  /** Gives back how many bytes were sent. Rejects when the printer did not take them. */
  send(address: PrinterAddress, bytes: Uint8Array, timeoutMs: number): Promise<number>;
}

export interface Platform {
  readonly kind: PlatformKind;
  readonly app: AppInfo;
  readonly prefs: KeyValueStore;
  readonly secrets: SecretStore;
  readonly printer: PrinterTransport;
  /**
   * How an address is written. A browser shows real paths (`/inventario`). Inside a shell the
   * page is a local file with no server behind it, so the route goes after a `#`.
   */
  readonly urlStyle: 'path' | 'hash';
  /**
   * Opens this shell's SQLite. Only the local store calls it (`local/core.ts`), once, and
   * brings the schema up to date: nothing else in the app holds the database.
   */
  openDatabase(): Promise<LocalDb>;
}
