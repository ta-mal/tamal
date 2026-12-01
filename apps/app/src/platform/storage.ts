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
 * NOT a protected store: the same webview storage behind the `SecretStore` interface, so the
 * code that will hold real tokens is already written against the right shape.
 *
 * #140 and #141 replace it per shell: Keychain on iOS, Keystore on Android, the system's
 * credential store on desktop (docs/tamal/04-client-stack.md, section 5). A browser has no
 * such store; there this stays, and that is the accepted limit of the web build.
 */
export function createUnprotectedSecretStore(store: KeyValueStore): SecretStore {
  return {
    isProtected: false,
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
