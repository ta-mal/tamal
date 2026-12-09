import { createUnprotectedSecretStore } from './storage';
import type { KeyValueStore, SecretStore } from './types';

/**
 * Secrets in a browser, which has no Keychain: the safest thing a web page can do.
 *
 * Each value is encrypted (AES-GCM, 256 bits) with a key made on this device by WebCrypto as
 * NOT extractable: the page can ask the browser to encrypt and decrypt with it, but no script
 * can read the key itself. The key and the encrypted values live in IndexedDB.
 *
 * What that buys, and what it does not (docs/tamal/08-pairing-and-login.md, section 3):
 * - the credential is not sitting in `localStorage` as readable text, and it never leaves in a
 *   copy of the page's storage that lacks the key;
 * - a script running inside the app (an injected one) can still ask for it to be decrypted,
 *   which is why the build carries a content security policy;
 * - someone with the browser's profile folder has both the key and the values;
 * - the browser may delete all of it (storage pressure, "clear site data").
 * So `isProtected` stays false, and a browser is the fallback POS, not the recommended one.
 *
 * Where a browser offers neither IndexedDB nor WebCrypto (a page served over plain http, some
 * private windows) the plain store is used instead: there is nothing better to choose.
 */

const DATABASE = 'tamal-secrets';
const STORE = 'values';
/** The record that holds the key. No secret has this name: names are plain words. */
const KEY_RECORD = '#key';

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB request failed.'));
    };
  });
}

/** Runs one write and resolves only when its transaction is durable, not when it was queued. */
function write(db: IDBDatabase, run: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error('IndexedDB write failed.'));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error('IndexedDB write was aborted.'));
    };
    run(tx.objectStore(STORE));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DATABASE, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error('IndexedDB could not be opened.'));
    };
    req.onblocked = () => {
      reject(new Error('IndexedDB is blocked by another tab.'));
    };
  });
}

/**
 * The device's key: the one already stored, or a new one. Made before the transaction opens
 * (a transaction ends when its turn of the event loop does) and only kept if no other tab
 * stored one first.
 */
async function deviceKey(db: IDBDatabase): Promise<CryptoKey> {
  const existing = (await request(db.transaction(STORE).objectStore(STORE).get(KEY_RECORD))) as
    CryptoKey | undefined;
  if (existing !== undefined) return existing;
  const candidate = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  // `add` fails when another tab stored its key in between: then that one is the key.
  await write(db, (store) => store.add(candidate, KEY_RECORD)).catch(() => undefined);
  const kept = (await request(db.transaction(STORE).objectStore(STORE).get(KEY_RECORD))) as
    CryptoKey | undefined;
  if (kept === undefined) throw new Error('The device key could not be stored.');
  return kept;
}

function isSealed(value: unknown): value is Sealed {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Partial<Sealed>;
  return record.iv instanceof Uint8Array && record.data instanceof ArrayBuffer;
}

export function isWebSecretStoreSupported(): boolean {
  return (
    typeof indexedDB !== 'undefined' &&
    typeof crypto !== 'undefined' &&
    // Missing on a page that is not a secure context (plain http to another machine).
    typeof crypto.subtle !== 'undefined'
  );
}

export function createWebSecretStore(plain: KeyValueStore): SecretStore {
  const fallback = createUnprotectedSecretStore(plain);
  if (!isWebSecretStoreSupported()) return fallback;

  let opening: Promise<{ db: IDBDatabase; key: CryptoKey } | null> | undefined;
  let refused = false;
  /** Null: this browser refuses IndexedDB here (a private window): the plain store is used. */
  function ready(): Promise<{ db: IDBDatabase; key: CryptoKey } | null> {
    opening ??= openDatabase().then(
      async (db) => ({ db, key: await deviceKey(db) }),
      () => {
        refused = true;
        return null;
      },
    );
    return opening;
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  // The name of the secret is bound to its value: one cannot be swapped for another.
  const cipher = (iv: Uint8Array<ArrayBuffer>, name: string) => ({
    name: 'AES-GCM',
    iv,
    additionalData: encoder.encode(name),
  });

  return {
    isProtected: false,
    get storage() {
      return refused ? ('browserPlain' as const) : ('browserEncrypted' as const);
    },

    async get(name) {
      const open = await ready();
      if (open === null) return fallback.get(name);
      const record: unknown = await request(
        open.db.transaction(STORE).objectStore(STORE).get(name),
      );
      if (record === undefined) return null;
      if (!isSealed(record)) throw new Error('A stored secret is not in the expected shape.');
      const plainText = await crypto.subtle.decrypt(cipher(record.iv, name), open.key, record.data);
      return decoder.decode(plainText);
    },

    async set(name, value) {
      const open = await ready();
      if (open === null) return fallback.set(name, value);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt(cipher(iv, name), open.key, encoder.encode(value));
      const sealed: Sealed = { iv, data };
      await write(open.db, (store) => store.put(sealed, name));
    },

    async remove(name) {
      const open = await ready();
      if (open === null) return fallback.remove(name);
      await write(open.db, (store) => store.delete(name));
    },
  };
}
