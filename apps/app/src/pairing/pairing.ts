import { type ApiClient, type DevicePlatform, isApiError } from '@tamal/api-client';
import { type DatabaseInfo, type LocalStore, q } from '../local/index';
import type { SyncContext, SyncEngine } from '../local/sync';
import type { KeyValueStore, PlatformKind, SecretStore } from '../platform';
import { type DeviceCredential, readCredential, writeCredential } from './credential';

/**
 * Which location this device sells at, and the credential that proves it (#141).
 *
 * A manager pairs a device once: the device trades a short code for a token
 * (`POST /v1/devices/pair`), keeps it in the platform's protected store and from then on
 * syncs for that location whoever is at the screen, also while it is locked.
 *
 * The states, and why there is no "half paired" one:
 *
 *   loading      the protected store is being read (the app just opened)
 *   unavailable  the protected store could not be read, or the device holds a credential and
 *                its database cannot keep anything (a browser whose storage another tab
 *                holds). NOT "unpaired": nothing is decided, and nothing may be sold
 *   unpaired     no credential. `lostData`: there is one, but the local database is not the
 *                one it was made for (the app was reinstalled): it must be paired again
 *   paired       a credential. Whether the first snapshot is on the device is the sync
 *                engine's to say (`hasSnapshot`), and it resumes by itself after a restart
 *   paired, revoked   the server said this device is no longer paired. Nothing syncs, nobody
 *                signs in, and nothing on the device is deleted
 *
 * The credential is one value written in one call (`credential.ts`), so a kill at any moment
 * leaves either all of it or none.
 *
 * Like the session and the sync engine, a store outside React.
 */

/** A paired device as the screens see it. The token is not here: it never leaves this file. */
export interface PairedDevice {
  deviceId: string;
  locationId: string;
  name: string;
  folioPrefix: string;
  pairedAt: string;
}

export type PairingState =
  | { status: 'loading' }
  | { status: 'unavailable'; what: 'credential' | 'database' }
  | { status: 'unpaired'; lostData: boolean }
  | { status: 'paired'; device: PairedDevice; revoked: boolean };

/** Why a code did not pair the device, in the terms a person can act on. */
export type PairFailure =
  /** The server does not know the code: mistyped, or expired. */
  | 'invalidCode'
  /** The code was already traded for a token. */
  | 'usedCode'
  /** No network, or no server: nothing was sent, or nothing came back. */
  | 'offline'
  | 'rateLimited'
  | 'upgradeRequired'
  /** The code is for another location, and this device holds unsent changes of the first. */
  | 'otherLocation'
  /** The server accepted the code and this device could not keep the credential. */
  | 'storage'
  /** This device cannot keep data at all right now (a browser tab without its storage). */
  | 'database'
  | 'failed';

export class PairingError extends Error {
  readonly reason: PairFailure;
  constructor(reason: PairFailure, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PairingError';
    this.reason = reason;
  }
}

export interface DevicePairing {
  getState: () => PairingState;
  subscribe: (listener: () => void) => () => void;
  /** Reads the protected store. Safe to call more than once; again after `unavailable`. */
  start: () => Promise<void>;
  /**
   * Trades a manager's code for the device credential and keeps it. Rejects with a
   * `PairingError`. When it resolves the device is paired and the first snapshot has been
   * asked for; when it rejects nothing on the device changed.
   */
  pair: (input: { code: string; name: string }) => Promise<PairedDevice>;
  /** Whose data to sync: the sync engine's `context`. Null while not paired, or revoked. */
  context: () => SyncContext | null;
  /** The bearer token of `deviceAuth`, for the API client and nothing else. */
  token: () => string | null;
  /**
   * Asks the server whether it still knows this device. Called when a sync was refused, and
   * by "Volver a comprobar" on a revoked device: the server decides both ways.
   */
  recheck: () => Promise<'paired' | 'revoked' | 'unreachable' | 'unknown'>;
  /** Follows the sync engine: a sync the server refuses as un-paired is checked and kept. */
  watch: (sync: Pick<SyncEngine, 'getState' | 'subscribe'>) => () => void;
  /**
   * TEMPORARY, with the demo sign-in (`session/demoAuth.ts`): a device that is not paired
   * adopts the location of the demo person, so the app can be seen with data and no code.
   * Refused on a device that holds a credential. Goes away with the demo sign-in (#140).
   */
  connect: (locationId: string) => Promise<void>;
}

export interface PairingOptions {
  secrets: SecretStore;
  /** Only for the demo location (`posLocation`). Nothing of a real pairing is kept here. */
  prefs: KeyValueStore;
  local: LocalStore;
  /** Asked when first needed: the API client and this store are made for each other. */
  api: () => Pick<ApiClient, 'call'>;
  /** Where the API client sends its calls right now (`config.ts`). */
  serverUrl: () => string;
  platform: DevicePlatform;
  appVersion: string;
  /**
   * FOR BROWSER TESTS ONLY. True lets a device be paired on a database that is kept in
   * memory. The test browser for the iPhone's engine (Playwright's WebKit) has no file
   * storage at all, and without this nothing of the lock screen could be tested in it. A
   * device paired like that forgets everything when the page is reloaded.
   */
  acceptsVolatileDatabase?: () => boolean;
  now?: () => number;
}

const DEMO_LOCATION_KEY = 'posLocation';
/** What the local store accepts as a folio prefix (`local/device.ts`). */
const FOLIO_PREFIX = /^[A-Za-z0-9]{1,8}$/;
const CODE = /^[0-9]{6}$/;

/** The contract's name for where the app runs. A desktop is a Mac or a Windows PC. */
export function devicePlatformOf(kind: PlatformKind, userAgent: string): DevicePlatform {
  if (kind !== 'desktop') return kind;
  return /Mac/i.test(userAgent) ? 'macos' : 'windows';
}

function deviceOf(credential: DeviceCredential): PairedDevice {
  const { deviceId, locationId, name, folioPrefix, pairedAt } = credential;
  return { deviceId, locationId, name, folioPrefix, pairedAt };
}

function failureOf(error: unknown): PairingError {
  if (error instanceof PairingError) return error;
  if (!isApiError(error)) {
    return new PairingError('failed', 'Pairing failed before the server answered.', {
      cause: error,
    });
  }
  const reason: PairFailure = error.unreachable
    ? 'offline'
    : error.code === 'conflict' ||
        error.code === 'version_conflict' ||
        error.code === 'idempotency_conflict'
      ? 'usedCode'
      : error.code === 'not_found' ||
          error.code === 'validation_error' ||
          error.code === 'unauthenticated' ||
          error.code === 'forbidden'
        ? 'invalidCode'
        : error.code === 'rate_limited'
          ? 'rateLimited'
          : error.code === 'upgrade_required'
            ? 'upgradeRequired'
            : 'failed';
  // The message is the server's, about the code. The code itself is never in it.
  return new PairingError(reason, error.message, { cause: error });
}

export function createPairing(options: PairingOptions): DevicePairing {
  const { secrets, prefs, local } = options;
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  let state: PairingState = { status: 'loading' };
  /** The credential, token included. Only `token()` and the server calls below read it. */
  let credential: DeviceCredential | null = null;
  let demoLocationId = prefs.get(DEMO_LOCATION_KEY);
  let starting: Promise<void> | null = null;
  let pairing: Promise<PairedDevice> | null = null;
  let checking: Promise<'paired' | 'revoked' | 'unreachable' | 'unknown'> | null = null;

  /** A database a point of sale can live on: one that is still there after a restart. */
  const keeps = (database: DatabaseInfo): boolean =>
    database.persistent || options.acceptsVolatileDatabase?.() === true;

  function set(next: PairingState): void {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  /** The folio prefix of the credential, on the local database. Idempotent: run at every start. */
  async function ensureFolioPrefix(held: DeviceCredential): Promise<void> {
    const identity = await local.device.identity();
    if (identity.folioPrefix !== held.folioPrefix) await local.device.pair(held.folioPrefix);
  }

  async function read(): Promise<void> {
    let held: DeviceCredential | null;
    try {
      held = await readCredential(secrets);
    } catch {
      credential = null;
      set({ status: 'unavailable', what: 'credential' });
      return;
    }
    if (held === null) {
      credential = null;
      set({ status: 'unpaired', lostData: false });
      return;
    }
    try {
      // A paired device sells from its database. One that keeps nothing (a browser gives a
      // database in memory when another tab holds the file) is not a database to sell from,
      // and its empty state says nothing about what the device really holds.
      if (!keeps(await local.ready())) throw new Error('The database keeps nothing.');
      // The credential belongs to the database that made the device's id. Another id means
      // the database is a new one (the app was reinstalled and the Keychain outlived it):
      // its facts would be signed by a device the server never paired.
      const identity = await local.device.identity();
      if (identity.deviceId !== held.deviceId) {
        credential = null;
        set({ status: 'unpaired', lostData: true });
        return;
      }
      await ensureFolioPrefix(held);
    } catch {
      credential = null;
      set({ status: 'unavailable', what: 'database' });
      return;
    }
    credential = held;
    set({ status: 'paired', device: deviceOf(held), revoked: held.revokedAt !== null });
  }

  /**
   * True while the app talks to the server that issued the credential. The token goes nowhere
   * else: someone who types another address in the diagnostics screen gets no token sent to
   * it, and no sync.
   */
  function atItsServer(): boolean {
    return credential !== null && credential.server === options.serverUrl();
  }

  function start(): Promise<void> {
    // A store that could not be read is read again by whoever asks next ("Reintentar").
    if (state.status === 'unavailable') starting = null;
    starting ??= read();
    return starting;
  }

  async function doPair(input: { code: string; name: string }): Promise<PairedDevice> {
    const code = input.code.trim();
    const name = input.name.trim();
    if (!CODE.test(code) || name === '') {
      throw new PairingError(
        'invalidCode',
        'A pairing code is six digits, and a device has a name.',
      );
    }
    if (state.status === 'loading' || state.status === 'unavailable') {
      throw new PairingError('storage', 'The protected store of this device was not read yet.');
    }

    let granted: DeviceCredential;
    try {
      // Before the code is spent: a device that cannot keep its data cannot be a POS.
      const database = await local.ready().catch(() => null);
      if (database === null || !keeps(database)) {
        throw new PairingError('database', 'This device cannot keep data right now.');
      }
      const identity = await local.device.identity();
      const response = await options.api().call('pairDevice', {
        body: {
          code,
          device_id: identity.deviceId,
          name,
          platform: options.platform,
          app_version: options.appVersion,
        },
      });
      const { device, device_token: token } = response;
      if (typeof token !== 'string' || token === '' || !FOLIO_PREFIX.test(device.folio_prefix)) {
        throw new PairingError('failed', 'The server answered a pairing this device cannot use.');
      }

      // Changes made at another location and never sent would be stranded behind a token
      // that cannot send them. Refuse here, before anything is kept.
      const [status, outbox] = await Promise.all([local.read(q.status()), local.read(q.outbox())]);
      if (
        outbox.count > 0 &&
        status.location !== null &&
        status.location.id !== device.location_id
      ) {
        throw new PairingError(
          'otherLocation',
          'This device holds unsent changes of another location.',
        );
      }

      granted = {
        v: 1,
        token,
        server: options.serverUrl(),
        deviceId: identity.deviceId,
        locationId: device.location_id,
        name: device.name,
        folioPrefix: device.folio_prefix,
        pairedAt: new Date(now()).toISOString(),
        revokedAt: null,
      };
    } catch (error) {
      throw failureOf(error);
    }

    try {
      await writeCredential(secrets, granted);
    } catch (error) {
      throw new PairingError('storage', 'The device credential could not be saved.', {
        cause: error,
      });
    }
    credential = granted;
    // A real pairing ends the demo: the location is the credential's from now on.
    demoLocationId = null;
    prefs.remove(DEMO_LOCATION_KEY);
    // The prefix is on the credential, so a failure here is repaired at the next start.
    await ensureFolioPrefix(granted).catch(() => undefined);
    const device = deviceOf(granted);
    set({ status: 'paired', device, revoked: false });
    return device;
  }

  /** One call with the device's token that changes nothing: does the server still know it? */
  async function ask(
    held: DeviceCredential,
  ): Promise<'paired' | 'revoked' | 'unreachable' | 'unknown'> {
    try {
      const cursor = await local.incoming.cursor().catch(() => null);
      await options.api().call('pullPosChanges', {
        query: { location_id: held.locationId, cursor: cursor ?? '0', limit: 1 },
        timeoutMs: 8000,
      });
      return 'paired';
    } catch (error) {
      if (!isApiError(error)) return 'unknown';
      if (error.unreachable) return 'unreachable';
      // Only the contract's own answer counts: a proxy's 401 page is `bad_response`.
      return error.code === 'unauthenticated' ? 'revoked' : 'unknown';
    }
  }

  async function doRecheck(): Promise<'paired' | 'revoked' | 'unreachable' | 'unknown'> {
    const held = credential;
    if (held === null || state.status !== 'paired') return 'unknown';
    // Another server's "I do not know you" says nothing about this device's pairing.
    if (!atItsServer()) return 'unknown';
    const answer = await ask(held);
    // Someone paired the device again while the question travelled: that answer is stale.
    if (credential !== held) return answer;
    const revoked = held.revokedAt !== null;
    if ((answer === 'revoked') === revoked || answer === 'unreachable' || answer === 'unknown') {
      return answer;
    }
    const next: DeviceCredential = {
      ...held,
      revokedAt: answer === 'revoked' ? new Date(now()).toISOString() : null,
    };
    credential = next;
    // Remembered across restarts. If it cannot be written, the server says it again next time.
    await writeCredential(secrets, next).catch(() => undefined);
    set({ status: 'paired', device: deviceOf(next), revoked: next.revokedAt !== null });
    return answer;
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    start,

    pair(input) {
      pairing ??= doPair(input).finally(() => {
        pairing = null;
      });
      return pairing;
    },

    context() {
      if (state.status === 'paired') {
        return state.revoked || !atItsServer() ? null : { locationId: state.device.locationId };
      }
      if (state.status === 'unpaired' && !state.lostData && demoLocationId !== null) {
        return { locationId: demoLocationId };
      }
      return null;
    },

    token: () => (state.status === 'paired' && atItsServer() ? (credential?.token ?? null) : null),

    recheck() {
      checking ??= doRecheck().finally(() => {
        checking = null;
      });
      return checking;
    },

    watch(sync) {
      const look = () => {
        if (sync.getState().problem !== 'unauthenticated') return;
        if (state.status !== 'paired' || state.revoked) return;
        // One refusal is checked once more before the device is locked for everyone.
        checking ??= doRecheck().finally(() => {
          checking = null;
        });
      };
      look();
      return sync.subscribe(look);
    },

    async connect(locationId) {
      await start();
      if (state.status !== 'unpaired' || state.lostData) {
        throw new Error('This device is paired: it does not adopt a demo location.');
      }
      // A prefix of its own, so two demo devices on one mock do not issue the same folios.
      const device = await local.device.identity();
      if (device.folioPrefix === null) {
        await local.device.pair(`D${device.deviceId.slice(-2).toUpperCase()}`);
      }
      if (locationId === demoLocationId) return;
      demoLocationId = locationId;
      prefs.set(DEMO_LOCATION_KEY, locationId);
      for (const listener of [...listeners]) listener();
    },
  };
}
