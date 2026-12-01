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
 * Where a `SecretStore` keeps its values, for the diagnostics screen and for the code that
 * must know how much to trust it (docs/tamal/08-pairing-and-login.md, section 3).
 *
 * - `keychain`: the iOS Keychain, this device only, readable after the first unlock.
 * - `keystore`: Android: encrypted with a key that never leaves the Android Keystore.
 * - `credentialStore`: the desktop's own store (macOS Keychain, Windows Credential Manager).
 * - `browserEncrypted`: a browser has no such store. The value is encrypted with a key the
 *   page can use but not read; it stops a casual look, not someone with the browser's files.
 * - `browserPlain`: the webview's plain storage, where nothing better exists (unit tests, a
 *   page served without https).
 */
export type SecretStorageKind =
  'keychain' | 'keystore' | 'credentialStore' | 'browserEncrypted' | 'browserPlain';

/**
 * Where tokens live: the session of a login (#140) and the device credential of a paired POS
 * (#141). On a phone this is the Keychain or the Keystore, on a desktop the system's
 * credential store. Asynchronous because those are reached through a native bridge.
 *
 * A value that is not there answers `null`. A store that could not be read REJECTS: the two
 * must never be confused, or a device whose store hiccuped would look un-paired.
 */
export interface SecretStore {
  /**
   * True when the system's protected store holds the values (`keychain`, `keystore`,
   * `credentialStore`). False in a browser, whose limits the doc states plainly.
   */
  readonly isProtected: boolean;
  readonly storage: SecretStorageKind;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/**
 * A touch the hand feels, where the device can make one: a phone or a tablet. Never the only
 * signal: whatever it says is also on the screen in words. Calls never throw and never wait.
 */
export interface Haptics {
  /** False where nothing can vibrate: a desktop, most browsers. */
  readonly isAvailable: boolean;
  /** Something was refused: a wrong PIN. */
  error(): void;
  /** Something worked: the PIN was right. */
  success(): void;
}

export interface PrinterAddress {
  host: string;
  port: number;
}

/**
 * Where a printer is and how it is reached. Today only a network printer (raw TCP, usually
 * port 9100). USB and Bluetooth will be more members of this union, each with its own
 * address, and nothing above the transport changes: a job is still a conversation of bytes.
 */
export interface TcpPrinterTarget extends PrinterAddress {
  transport: 'tcp';
}
export type PrinterTarget = TcpPrinterTarget;
export type PrinterTransportKind = PrinterTarget['transport'];

/**
 * An open conversation with one printer: the job goes out with `write`, and what the printer
 * answers (its status, the confirmation that it finished) comes back with `read`.
 * Every failure is a `PrinterError`.
 */
export interface PrinterConnection {
  /** Resolves once the system has taken every byte. */
  write(bytes: Uint8Array, timeoutMs: number): Promise<void>;
  /**
   * What the printer has sent, up to `maxBytes`. Waits up to `timeoutMs` for the first byte
   * and gives an empty array when none came: a printer that stays silent is not an error.
   * Rejects with the code `closed` when the printer hung up.
   */
  read(maxBytes: number, timeoutMs: number): Promise<Uint8Array>;
  /** Never rejects. Safe to call twice. */
  close(): Promise<void>;
}

/** How this shell talks to printers. */
export interface PrinterTransport {
  /** False where no connection to a printer can be opened at all: a browser. */
  readonly isAvailable: boolean;
  /** The kinds of printer this shell can reach. Empty in a browser. */
  readonly kinds: readonly PrinterTransportKind[];
  /**
   * Writes the bytes and closes, without listening for an answer: the spike's one-way call,
   * which the diagnostics screen still uses. Gives back how many bytes were sent.
   */
  send(address: PrinterAddress, bytes: Uint8Array, timeoutMs: number): Promise<number>;
  /** Opens a conversation. Rejects with a `PrinterError` that says why it could not. */
  connect(target: PrinterTarget, timeoutMs: number): Promise<PrinterConnection>;
}

/**
 * What the system does with the app when it is not on screen. It decides what "your sales
 * are safe" can promise (docs/tamal/06-local-data.md section 11):
 *
 * - `continues`: the app keeps running behind other windows, and keeps sending (desktop).
 *   Quitting it stops it.
 * - `throttled`: a tab that is not in front keeps running, slowly, until the browser decides
 *   to unload it. Closing the tab stops it (web).
 * - `suspended`: the system stops the app a few seconds after it leaves the screen, and wakes
 *   it only when a person opens it again (iOS, Android). Nothing is sent in between.
 */
export type BackgroundBehaviour = 'continues' | 'throttled' | 'suspended';

/** Whether the app is in front, and what happens to it when it is not. */
export interface AppLifecycle {
  readonly background: BackgroundBehaviour;
  /**
   * Calls `listener` when the app leaves the front (`background`: the last moment that is
   * sure to run) and when it comes back (`foreground`). Returns how to stop.
   */
  onChange(listener: (where: 'foreground' | 'background') => void): () => void;
}

export interface Platform {
  readonly kind: PlatformKind;
  readonly lifecycle: AppLifecycle;
  readonly app: AppInfo;
  readonly prefs: KeyValueStore;
  readonly secrets: SecretStore;
  readonly haptics: Haptics;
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
