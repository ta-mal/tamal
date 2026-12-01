import type { KeyValueStore } from '../platform';
import type { LocalStore } from './index';
import type { SyncContext } from './sync';

/**
 * TEMPORARY: which location this device sells at, until a manager can pair it (#141).
 *
 * A paired device belongs to one location and keeps in step with it whoever is at the screen,
 * also while it is locked. That is what the sync engine needs to know (`context`). Until the
 * pairing exists, the device adopts the location of the first person who signs in with a POS
 * role, or of the diagnostics screen, and remembers it. It also gives itself a folio prefix,
 * which the real pairing gets from the server.
 *
 * #141 replaces this file: `context` then reads the paired device, and `local.device.pair`
 * is called with the prefix of `PairResponse.device`.
 */
export interface DevicePairing {
  context: () => SyncContext | null;
  subscribe: (listener: () => void) => () => void;
  /**
   * Adopts a location, once the device has its folio prefix. Changing the location later is
   * the sync engine's business (it refuses while changes of the first one are waiting).
   */
  connect: (locationId: string) => Promise<void>;
}

const KEY = 'posLocation';

export function createDemoPairing(prefs: KeyValueStore, local: LocalStore): DevicePairing {
  const listeners = new Set<() => void>();
  let locationId = prefs.get(KEY);

  return {
    context: () => (locationId === null ? null : { locationId }),

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async connect(next) {
      // A prefix of its own, so two demo devices on one mock do not issue the same folios.
      const device = await local.device.identity();
      if (device.folioPrefix === null) {
        await local.device.pair(`D${device.deviceId.slice(-2).toUpperCase()}`);
      }
      if (next === locationId) return;
      locationId = next;
      prefs.set(KEY, next);
      for (const listener of [...listeners]) listener();
    },
  };
}
