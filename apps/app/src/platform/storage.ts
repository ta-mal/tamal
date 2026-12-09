import type { KeyValueStore, SecretStore } from './types';

/**
 * The webview's own storage (`localStorage`), which every shell has. A value that cannot be
 * saved (private mode, storage blocked) is kept in memory, so it lasts until the app closes.
 */
export function createWebKeyValueStore(prefix: string): KeyValueStore {
  const memory = new Map<string, string>();
  const storage = (): Storage | null => {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null; // reading the property itself can throw when storage is blocked
    }
  };
  return {
    get(key) {
      try {
        return storage()?.getItem(prefix + key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    set(key, value) {
      memory.set(key, value);
      try {
        storage()?.setItem(prefix + key, value);
      } catch {
        // Kept in memory only.
      }
    },
    remove(key) {
      memory.delete(key);
      try {
        storage()?.removeItem(prefix + key);
      } catch {
        // Nothing to remove.
      }
    },
  };
}

/**
 * NOT a protected store: the webview's plain storage behind the `SecretStore` interface.
 *
 * Only for where nothing better exists: unit tests, and a browser that has neither IndexedDB
 * nor WebCrypto (a page served over plain http). Every shell has a real store
 * (`shells/capacitor.ts`, `shells/tauri.ts`) and a browser encrypts (`webSecrets.ts`).
 */
export function createUnprotectedSecretStore(store: KeyValueStore): SecretStore {
  return {
    isProtected: false,
    storage: 'browserPlain',
    get: (key) => Promise.resolve(store.get(key)),
    set: (key, value) => {
      store.set(key, value);
      return Promise.resolve();
    },
    remove: (key) => {
      store.remove(key);
      return Promise.resolve();
    },
  };
}
