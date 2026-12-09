import { pbkdf2Sync } from 'node:crypto';
import type { PinVerifier, PosStaff } from '@tamal/api-client';
import { STAFF } from '@tamal/pos-documents/testing';
import type { KeyValueStore, SecretStore } from '../platform';

/**
 * For the tests of pairing and of the PIN: verifiers made the way the server makes them
 * (PBKDF2-HMAC-SHA-256 of the PIN's digits, as `apps/mock-api/demo.py` does with Python's
 * `hashlib`), invented people, and the two kinds of storage as plain memory.
 */

export function verifierFor(
  pin: string,
  salt = 'sal-de-prueba-01',
  iterations = 100_000,
): PinVerifier {
  const saltBytes = Buffer.from(salt);
  return {
    algo: 'pbkdf2-sha256',
    iterations,
    salt_b64: saltBytes.toString('base64'),
    hash_b64: pbkdf2Sync(pin, saltBytes, iterations, 32, 'sha256').toString('base64'),
  };
}

/** The digits of a PIN as the pad hands them over: ASCII bytes, to be overwritten. */
export function typed(pin: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(pin, (char) => char.charCodeAt(0));
}

const id = (index: number): string => {
  const staffId = STAFF[index];
  if (staffId === undefined) throw new Error(`The fixtures have no staff ${index}.`);
  return staffId;
};

export const ANA: PosStaff = {
  id: id(0),
  display_name: 'Ana',
  role: 'waiter',
  permissions: ['pos.sell', 'catalog.read'],
  is_active: true,
  pin: verifierFor('3333', 'sal-de-ana-00001'),
};

export const BETO: PosStaff = {
  id: id(1),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement', 'catalog.read'],
  is_active: true,
  pin: verifierFor('222222', 'sal-de-beto-0001'),
};

/** A manager whose PIN nobody set yet. */
export const MARISOL: PosStaff = {
  id: id(2),
  display_name: 'Marisol',
  role: 'manager',
  permissions: ['pos.sell', 'pos.pay', 'pos.void', 'pos.discount', 'devices.manage'],
  is_active: true,
  pin: null,
};

export const PIN_PEOPLE: PosStaff[] = [ANA, BETO, MARISOL];

export interface MemoryPrefs extends KeyValueStore {
  /** Everything kept, as one text: to look for what must never be in it. */
  dump(): string;
}

export function memoryPrefs(): MemoryPrefs {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
    },
    remove: (key) => {
      values.delete(key);
    },
    dump: () => JSON.stringify([...values]),
  };
}

export interface MemorySecrets extends SecretStore {
  /** Makes the store fail like a Keychain that does not answer. */
  broken: { reads: boolean; writes: boolean };
  values: Map<string, string>;
}

/** A protected store in memory. It answers on a later turn, like a native bridge. */
export function memorySecrets(): MemorySecrets {
  const values = new Map<string, string>();
  const broken = { reads: false, writes: false };
  const later = async (): Promise<void> => {
    await Promise.resolve();
  };
  return {
    isProtected: true,
    storage: 'keychain',
    broken,
    values,
    async get(key) {
      await later();
      if (broken.reads) throw new Error('The store did not answer.');
      return values.get(key) ?? null;
    },
    async set(key, value) {
      await later();
      if (broken.writes) throw new Error('The store did not answer.');
      values.set(key, value);
    },
    async remove(key) {
      await later();
      if (broken.writes) throw new Error('The store did not answer.');
      values.delete(key);
    },
  };
}

/** A clock a test moves by hand: for the forward-only clock and for the wall clock. */
export function handClock(start = 0) {
  let value = start;
  return {
    now: () => value,
    advance(ms: number) {
      value += ms;
    },
    set(next: number) {
      value = next;
    },
  };
}
