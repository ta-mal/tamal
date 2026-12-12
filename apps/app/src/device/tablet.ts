import type { LocationRef, PairResponse, PosStaff, TenantRef } from '@tamal/api-client';
import { parseTries, type Tries } from '../pin/throttle';
import type { PairingAttempt } from './pairing';
import { type KeyValue, Vault } from './store';

/** What the tablet knows about its own pairing (not secret). */
export interface Paired {
  deviceId: string;
  name: string;
  folioPrefix: string;
  tenant: TenantRef;
  location: LocationRef;
}

/** What only the tablet may hold: kept sealed in the vault. */
export interface Secrets {
  token: string;
  verifierKeyB64: string;
}

export type UnpairedReason = 'revoked' | 'unknown';

/** People who may open this tablet, as the last snapshot listed them. */
export interface StaffList {
  staff: PosStaff[];
  savedAt: string;
}

function isPaired(v: unknown): v is Paired {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.deviceId === 'string' && typeof p.name === 'string' && typeof p.location === 'object'
  );
}

function isSecrets(v: unknown): v is Secrets {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return typeof s.token === 'string' && typeof s.verifierKeyB64 === 'string';
}

/** The tablet's own storage: pairing, sealed secrets, the staff list and wrong-PIN counts. */
export class Tablet {
  private readonly vault: Vault;

  constructor(private readonly kv: KeyValue) {
    this.vault = new Vault(kv);
  }

  /** The pairing and its secrets, or null when the tablet is not paired (or lost its key). */
  async load(): Promise<{ paired: Paired; secrets: Secrets } | null> {
    const paired = await this.kv.get('paired');
    const secrets = await this.vault.take('secrets');
    return isPaired(paired) && isSecrets(secrets) ? { paired, secrets } : null;
  }

  async savePairing(answer: PairResponse): Promise<{ paired: Paired; secrets: Secrets }> {
    const paired: Paired = {
      deviceId: answer.device.id,
      name: answer.device.name,
      folioPrefix: answer.device.folio_prefix,
      tenant: answer.tenant,
      location: answer.location,
    };
    const secrets: Secrets = {
      token: answer.device_token,
      verifierKeyB64: answer.verifier_key_b64,
    };
    await this.vault.put('secrets', secrets);
    await this.kv.set('paired', paired);
    await this.kv.set('last-device-id', paired.deviceId);
    await this.kv.delete('unpaired');
    await this.vault.remove('pairing-attempt');
    return { paired, secrets };
  }

  /**
   * The pairing request in flight (code, device id, retry secret), sealed until an answer
   * arrives: scanning the same QR again after a reload repeats it, as contract 5.8 asks.
   */
  async saveAttempt(attempt: PairingAttempt): Promise<void> {
    await this.vault.put('pairing-attempt', attempt);
  }

  async attemptFor(code: string): Promise<PairingAttempt | null> {
    const a = await this.vault.take('pairing-attempt');
    if (typeof a !== 'object' || a === null) return null;
    const { code: c, deviceId, retrySecret } = a as Record<string, unknown>;
    return c === code && typeof deviceId === 'string' && typeof retrySecret === 'string'
      ? { code, deviceId, retrySecret }
      : null;
  }

  /**
   * The tablet was un-paired (or the server no longer knows its token). Its token, key and
   * staff list go; its device id stays, so pairing it again keeps the same id (contract 5.8).
   */
  async forget(reason: UnpairedReason): Promise<void> {
    await this.vault.remove('secrets');
    await this.kv.delete('paired');
    await this.kv.delete('staff');
    await this.kv.set('unpaired', reason);
  }

  async unpairedReason(): Promise<UnpairedReason | null> {
    const r = await this.kv.get('unpaired');
    return r === 'revoked' || r === 'unknown' ? r : null;
  }

  async lastDeviceId(): Promise<string | null> {
    const id = await this.kv.get('last-device-id');
    return typeof id === 'string' ? id : null;
  }

  async saveStaff(staff: PosStaff[], savedAt: string): Promise<void> {
    await this.kv.set('staff', { staff, savedAt } satisfies StaffList);
  }

  async loadStaff(): Promise<StaffList | null> {
    const s = (await this.kv.get('staff')) as StaffList | undefined;
    return s !== undefined && Array.isArray(s.staff) ? s : null;
  }

  async tries(staffId: string): Promise<Tries> {
    return parseTries(await this.kv.get(`tries:${staffId}`));
  }

  async saveTries(staffId: string, tries: Tries): Promise<void> {
    await this.kv.set(`tries:${staffId}`, tries);
  }
}
