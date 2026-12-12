/**
 * Where the tablet keeps what it needs between starts.
 *
 * A browser has no protected store like the Keychain. The device token and the verifier key are
 * sealed with AES-GCM under a key WebCrypto made non-extractable: the page's code can use it but
 * never read it, and a dump of the stored values through the page's APIs is useless without it.
 * It is not a protected store: the browser writes that key to the profile's files beside the
 * sealed values, so a copy of the profile's files (a disk image, a stolen terminal, another
 * program run by the same user) unseals the token and the verifier key, and with the staff
 * verifiers every PIN falls offline. On the web build the profile is the device's database of
 * contract 5.7's threat table. What runs inside the page can also use the key.
 */
// TODO: #137 the native shells keep the vault key in the Keystore / Keychain.

export interface KeyValue {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export class MemoryKeyValue implements KeyValue {
  readonly map = new Map<string, unknown>();
  get(key: string): Promise<unknown> {
    return Promise.resolve(this.map.get(key));
  }
  set(key: string, value: unknown): Promise<void> {
    this.map.set(key, value);
    return Promise.resolve();
  }
  delete(key: string): Promise<void> {
    this.map.delete(key);
    return Promise.resolve();
  }
}

const DB_NAME = 'tamal-device';
const STORE = 'kv';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => {
      resolve(r.result);
    };
    r.onerror = () => {
      reject(r.error ?? new Error('IndexedDB request failed'));
    };
  });
}

/** IndexedDB, which keeps CryptoKey objects as they are (non-extractable stays so). */
export class IndexedDbKeyValue implements KeyValue {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(STORE);
      };
      r.onsuccess = () => {
        resolve(r.result);
      };
      r.onerror = () => {
        reject(r.error ?? new Error('IndexedDB did not open'));
      };
    });
    return this.db;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.open()).transaction(STORE, mode).objectStore(STORE);
  }

  async get(key: string): Promise<unknown> {
    return request((await this.store('readonly')).get(key));
  }
  async set(key: string, value: unknown): Promise<void> {
    await request((await this.store('readwrite')).put(value, key));
  }
  async delete(key: string): Promise<void> {
    await request((await this.store('readwrite')).delete(key));
  }
}

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

/** Values sealed with a key the page can use but not read. */
export class Vault {
  constructor(private readonly kv: KeyValue) {}

  private async key(): Promise<CryptoKey> {
    const existing = await this.kv.get('vault-key');
    if (existing instanceof CryptoKey) return existing;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    await this.kv.set('vault-key', key);
    return key;
  }

  async put(name: string, value: unknown): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(value));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.key(), plain);
    plain.fill(0);
    await this.kv.set(`sealed:${name}`, { iv, data } satisfies Sealed);
  }

  /** The value, or null when there is none or it cannot be opened (a key that was lost). */
  async take(name: string): Promise<unknown> {
    const sealed = (await this.kv.get(`sealed:${name}`)) as Sealed | undefined;
    if (sealed === undefined) return null;
    try {
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.iv },
        await this.key(),
        sealed.data,
      );
      return JSON.parse(new TextDecoder().decode(plain)) as unknown;
    } catch {
      return null;
    }
  }

  async remove(name: string): Promise<void> {
    await this.kv.delete(`sealed:${name}`);
  }
}
