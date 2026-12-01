import type { SecretStore } from '../platform';

/**
 * What a paired device keeps about itself: the token the server gave it, and the facts that
 * came with it. It is ONE value in the platform's secret store, written in one call, so a
 * device is either paired or not: there is no moment with a token and no record of whose it
 * is, or the other way round.
 *
 * It is never written anywhere else: not in the preferences, not in the SQLite documents, not
 * in a log. Only `pairing.ts` reads it, and it hands the token to the API client and nothing
 * else (docs/tamal/08-pairing-and-login.md, section 3).
 */
export interface DeviceCredential {
  v: 1;
  /** The bearer token of `deviceAuth`. The secret. */
  token: string;
  /**
   * The address of the server that issued the token. The token is only ever sent there: a
   * device pointed at another address (the diagnostics screen can do it) sends none.
   */
  server: string;
  /** The id this device made for itself and sent when it was paired. */
  deviceId: string;
  locationId: string;
  /** The name the manager gave the device ("Caja 1"). */
  name: string;
  /** Starts every folio this device issues. */
  folioPrefix: string;
  pairedAt: string;
  /** When the server said this device is no longer paired. Null: as far as it knows, it is. */
  revokedAt: string | null;
}

const KEY = 'deviceCredential';

function isCredential(value: unknown): value is DeviceCredential {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Partial<Record<keyof DeviceCredential, unknown>>;
  return (
    c.v === 1 &&
    typeof c.token === 'string' &&
    c.token !== '' &&
    typeof c.server === 'string' &&
    typeof c.deviceId === 'string' &&
    typeof c.locationId === 'string' &&
    typeof c.name === 'string' &&
    typeof c.folioPrefix === 'string' &&
    typeof c.pairedAt === 'string' &&
    (c.revokedAt === null || typeof c.revokedAt === 'string')
  );
}

/**
 * The credential, or null when this device holds none. Rejects when the store itself could
 * not be read: the caller must not take that for "not paired".
 */
export async function readCredential(secrets: SecretStore): Promise<DeviceCredential | null> {
  const saved = await secrets.get(KEY);
  if (saved === null) return null;
  try {
    const parsed: unknown = JSON.parse(saved);
    // Something else under this name (a future version, a damaged value) cannot be used.
    return isCredential(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeCredential(secrets: SecretStore, credential: DeviceCredential): Promise<void> {
  return secrets.set(KEY, JSON.stringify(credential));
}

export function clearCredential(secrets: SecretStore): Promise<void> {
  return secrets.remove(KEY);
}
