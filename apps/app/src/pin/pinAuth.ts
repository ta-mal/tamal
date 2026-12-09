import type { PosStaff, TokenProvider } from '@tamal/api-client';
import { type LocalStore, q } from '../local/index';
import type { DevicePairing } from '../pairing/pairing';
import type { KeyValueStore } from '../platform';
import { type AuthProvider, type SessionUser, userFromStaff } from '../session/types';
import { createPinThrottle, LOCK_AFTER_FAILURES, type PinThrottle } from './throttle';
import {
  MAX_PIN_DIGITS,
  MIN_PIN_DIGITS,
  parseVerifier,
  verifierTag,
  verifyPin,
  webCrypto,
} from './verifier';

/**
 * PIN login on a paired device (#141): who is at the screen, checked against the staff list
 * the snapshot left on the device, with no network.
 *
 * - `check` is the one place a PIN is compared. It counts the attempt first (`throttle.ts`),
 *   derives and compares (`verifier.ts`), and says what happened. `signIn` is `check` that
 *   also starts a session; a manager's PIN to authorise a void (#168) is `check` alone.
 * - The staff list is read from the local database on every attempt, so a PIN changed or a
 *   person deactivated on the server stops working at the next sync, and `refresh` ends a
 *   session whose person no longer passes.
 * - A session is never saved: closing the app, or its process being killed, is a lock.
 * - The device's token is the pairing's. A PIN session has no `userAuth` token: the contract
 *   defines none for a person who entered with a PIN.
 */

export type PinFailure =
  /** A wrong PIN. `attemptsLeft` before the first wait; 0 once waits have started. */
  | { ok: false; reason: 'wrong'; attemptsLeft: number; waitMs: number }
  /** The person is waiting after too many wrong PINs. Nothing was checked or counted. */
  | { ok: false; reason: 'waiting'; waitMs: number }
  /** Not on the device any more, deactivated, or without a PIN. */
  | { ok: false; reason: 'notAllowed' }
  /** This app cannot check this verifier (a newer scheme, or a page without WebCrypto). */
  | { ok: false; reason: 'unsupported' }
  /** The device is not paired, was un-paired, or has no data of its location yet. */
  | { ok: false; reason: 'deviceNotReady' };

export type PinCheck =
  | {
      ok: true;
      staff: PosStaff;
      /** Wrong PINs for this person since they last got in: worth telling them. */
      failedBefore: number;
    }
  | PinFailure;

export type PinSignIn = { ok: true; user: SessionUser; failedBefore: number } | PinFailure;

/** What the PIN pad needs to know about one person before anything is typed. */
export interface PinStatus {
  /** Milliseconds to wait before the next try. 0: they may type. */
  waitMs: number;
  /**
   * How many digits this person's PIN has, once they got in on this device with it. The pad
   * then enters by itself at the last digit. Null: not known, the person presses "Entrar".
   */
  pinLength: number | null;
}

export interface PinAuth extends AuthProvider {
  status: (staff: PosStaff) => PinStatus;
  /**
   * Checks a PIN. `pin` holds the typed digits as ASCII bytes and is filled with zeros
   * before this answers, whatever the answer.
   */
  check: (staffId: string, pin: Uint8Array<ArrayBuffer>) => Promise<PinCheck>;
  /** `check`, and on success the person becomes who this device acts as. */
  signIn: (staffId: string, pin: Uint8Array<ArrayBuffer>) => Promise<PinSignIn>;
  /** The staff id of whoever was signed in before the last lock, to send them back where they were. */
  lastStaffId: () => string | null;
  /** Saves how much of each wait is left (`throttle.ts`). */
  checkpoint: () => void;
}

export interface PinAuthOptions {
  local: Pick<LocalStore, 'read'>;
  pairing: Pick<DevicePairing, 'getState' | 'token'>;
  /** Where the attempt counters and the remembered PIN lengths are kept. */
  prefs: KeyValueStore;
  throttle?: PinThrottle;
  mono?: () => number;
}

const LENGTHS_KEY = 'pinLengths';

/** PIN lengths this device has seen work, by staff id, each tied to the PIN it was for. */
function createLengths(prefs: KeyValueStore) {
  type Saved = Record<string, { t: string; n: number }>;
  const read = (): Saved => {
    try {
      const parsed: unknown = JSON.parse(prefs.get(LENGTHS_KEY) ?? '{}');
      return typeof parsed === 'object' && parsed !== null ? (parsed as Saved) : {};
    } catch {
      return {};
    }
  };
  return {
    get(staffId: string, tag: string): number | null {
      const saved = read()[staffId];
      if (saved?.t !== tag || !Number.isInteger(saved.n)) return null;
      return saved.n >= MIN_PIN_DIGITS && saved.n <= MAX_PIN_DIGITS ? saved.n : null;
    },
    remember(staffId: string, tag: string, length: number): void {
      const saved = read();
      if (saved[staffId]?.t === tag && saved[staffId].n === length) return;
      saved[staffId] = { t: tag, n: length };
      prefs.set(LENGTHS_KEY, JSON.stringify(saved));
    },
  };
}

export function createPinAuth(options: PinAuthOptions): PinAuth {
  const { local, pairing, prefs } = options;
  const throttle =
    options.throttle ??
    createPinThrottle(options.mono === undefined ? { prefs } : { prefs, mono: options.mono });
  const lengths = createLengths(prefs);
  /** Who is signed in, and with which PIN: a changed PIN ends the session at the next sync. */
  let current: { staffId: string; tag: string } | null = null;
  let last: string | null = null;

  function deviceReady(): boolean {
    const state = pairing.getState();
    return state.status === 'paired' && !state.revoked;
  }

  async function findStaff(staffId: string): Promise<PosStaff | null> {
    const staff = await local.read(q.staff({ includeInactive: true }));
    // Counters of people the server removed are dropped. Never on an empty list: that is a
    // device between two snapshots, not a restaurant without staff.
    if (staff.length > 0) throttle.keepOnly(staff.map((person) => person.id));
    return staff.find((person) => person.id === staffId) ?? null;
  }

  async function check(staffId: string, pin: Uint8Array<ArrayBuffer>): Promise<PinCheck> {
    try {
      if (!deviceReady()) return { ok: false, reason: 'deviceNotReady' };
      const staff = await findStaff(staffId);
      if (staff?.is_active !== true || staff.pin == null) {
        return { ok: false, reason: 'notAllowed' };
      }
      const verifier = staff.pin;
      // Decided before the attempt is counted: a PIN this app cannot check is nobody's guess.
      try {
        parseVerifier(verifier);
      } catch {
        return { ok: false, reason: 'unsupported' };
      }
      if (webCrypto() === null) return { ok: false, reason: 'unsupported' };

      const tag = verifierTag(verifier);
      if (!throttle.begin(staffId, tag)) {
        return { ok: false, reason: 'waiting', waitMs: throttle.waitMs(staffId, tag) };
      }
      const length = pin.length;
      if (await verifyPin(pin, verifier)) {
        const failedBefore = throttle.succeed(staffId);
        lengths.remember(staffId, tag, length);
        return { ok: true, staff, failedBefore };
      }
      const failures = throttle.failures(staffId, tag);
      return {
        ok: false,
        reason: 'wrong',
        attemptsLeft: Math.max(0, LOCK_AFTER_FAILURES - failures),
        waitMs: throttle.waitMs(staffId, tag),
      };
    } finally {
      pin.fill(0);
    }
  }

  async function userOf(staff: PosStaff): Promise<SessionUser | null> {
    const { location } = await local.read(q.status());
    if (location === null) return null;
    return userFromStaff(staff, { id: location.id, name: location.name });
  }

  return {
    status(staff) {
      if (staff.pin == null) return { waitMs: 0, pinLength: null };
      const tag = verifierTag(staff.pin);
      return { waitMs: throttle.waitMs(staff.id, tag), pinLength: lengths.get(staff.id, tag) };
    },

    check,

    async signIn(staffId, pin) {
      const result = await check(staffId, pin);
      if (!result.ok) return result;
      const user = await userOf(result.staff);
      if (user === null || result.staff.pin == null) return { ok: false, reason: 'deviceNotReady' };
      current = { staffId, tag: verifierTag(result.staff.pin) };
      return { ok: true, user, failedBefore: result.failedBefore };
    },

    lastStaffId: () => last,

    checkpoint: throttle.checkpoint,

    // A PIN session is not kept: a device that restarts is locked.
    restore: () => Promise.resolve(null),

    async refresh() {
      if (current === null) return null;
      const signedIn = current;
      const end = (): null => {
        if (current === signedIn) current = null;
        return null;
      };
      if (!deviceReady()) return end();
      const staff = await findStaff(signedIn.staffId);
      // Gone, deactivated, without a PIN, or with a new one: the person signs in again.
      if (staff?.is_active !== true || staff.pin == null) return end();
      if (verifierTag(staff.pin) !== signedIn.tag) return end();
      return (await userOf(staff)) ?? end();
    },

    getToken: ((scheme) =>
      scheme === 'deviceAuth' ? pairing.token() : null) satisfies TokenProvider,

    signOut() {
      last = current?.staffId ?? last;
      current = null;
      return Promise.resolve();
    },
  };
}
