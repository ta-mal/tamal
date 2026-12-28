import type { LocationRef, PairResponse, PosStaff, TenantRef } from '@tamal/api-client';
import { exclusive } from '../lib/lock';
import {
  afterWrong,
  anchored,
  NO_TRIES,
  parseTries,
  waitLeft,
  type Clock,
  type Tries,
} from '../pin/throttle';
import type { PairingAttempt } from './pairing';
import { mergeStaff } from './staffList';
import { type KeyValue, Vault } from './store';

const SAVE_ATTEMPTS = 3;

/** One server time before another; a time that does not read is never older. */
function isOlder(at: string, than: string): boolean {
  const [a, b] = [Date.parse(at), Date.parse(than)];
  return Number.isFinite(a) && Number.isFinite(b) && a < b;
}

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
  private readonly unsaved = new Map<string, Tries>();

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
    // The reason goes first: each write is its own step, and a page that starts (a reload) or
    // another tab that looks between two of them must find the reason as soon as the pairing no
    // longer loads, never the plain welcome.
    await this.kv.set('unpaired', reason);
    await this.vault.remove('secrets');
    await this.kv.delete('paired');
    // #1764: under the staff list's lock, so a download on its way cannot save it again after
    // (`replaceStaff` and `mergeStaff` save only while the tablet is paired).
    await exclusive('staff', () => this.kv.delete('staff'));
  }

  /**
   * Paired, and (#1768) to the location a download or pull was asked for: one on its way while the
   * tablet was un-paired and paired to another location never saves the old location's staff.
   */
  private async isPairedTo(locationId: string): Promise<boolean> {
    const paired: unknown = await this.kv.get('paired');
    return isPaired(paired) && paired.location.id === locationId;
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

  /**
   * #1764: a download's whole list, taken at `at` by the server's clock, unless the list kept
   * is newer (a pull merged after that download was made). True when the list changed. Under
   * one lock every tab shares, as `mergeStaff`; nothing once the tablet is no longer paired to
   * `locationId`, the location it was asked for.
   */
  async replaceStaff(staff: PosStaff[], at: string, locationId: string): Promise<boolean> {
    return exclusive('staff', async () => {
      if (!(await this.isPairedTo(locationId))) return false;
      const kept = await this.loadStaff();
      if (kept !== null && isOlder(at, kept.savedAt)) return false;
      await this.saveStaff(staff, at);
      return kept === null || JSON.stringify(kept.staff) !== JSON.stringify(staff);
    });
  }

  /**
   * #1764: what a pull answered at `at` (the server's clock) about the staff, merged into the
   * list kept, by id (`mergeStaff`). Nothing when the tablet has no list yet (its download
   * brings the whole of it), the list kept is newer, or the tablet is no longer paired to
   * `locationId`, the location the pull was asked for. True when the list changed.
   */
  async mergeStaff(
    upserts: PosStaff[],
    deletedIds: string[],
    at: string,
    locationId: string,
  ): Promise<boolean> {
    return exclusive('staff', async () => {
      const kept = await this.loadStaff();
      if (kept === null || isOlder(at, kept.savedAt)) return false;
      if (!(await this.isPairedTo(locationId))) return false;
      const staff = mergeStaff(kept.staff, upserts, deletedIds);
      const changed = JSON.stringify(kept.staff) !== JSON.stringify(staff);
      if (changed || at !== kept.savedAt) await this.saveStaff(staff, at);
      return changed;
    });
  }

  /** The stored count, or the one kept in memory when the store refused to save a newer one. */
  async tries(staffId: string): Promise<Tries> {
    const stored = parseTries(await this.kv.get(`tries:${staffId}`));
    const unsaved = this.unsaved.get(staffId);
    return unsaved !== undefined && unsaved.wrong > stored.wrong ? unsaved : stored;
  }

  async saveTries(staffId: string, tries: Tries): Promise<void> {
    this.unsaved.delete(staffId);
    await this.kv.set(`tries:${staffId}`, tries);
  }

  /**
   * Gets a try at this person's PIN, counted as wrong BEFORE the PIN is tested (a right PIN then
   * clears the count with `clearTries`). Read, check and write happen under one lock shared by
   * every tab, so tabs typing at the same moment cannot test more PINs than the count allows.
   * `blocked`: the person is waiting, nothing was counted and no PIN may be tested. The save is
   * tried 3 times; when it still fails the count stays in memory for this page (`saved: false`).
   */
  async startTry(
    staffId: string,
    clock: Clock,
  ): Promise<{ blocked: boolean; tries: Tries; saved: boolean }> {
    return exclusive(`tries:${staffId}`, async () => {
      const current = await this.reanchor(staffId, clock);
      if (waitLeft(current, clock) > 0) return { blocked: true, tries: current, saved: true };
      const next = afterWrong(current, clock);
      const saved = await this.saveWithRetries(staffId, next);
      return { blocked: false, tries: next, saved };
    });
  }

  /** A right PIN: the count starts again, under the same lock as `startTry`. */
  async clearTries(staffId: string): Promise<void> {
    await exclusive(`tries:${staffId}`, async () => {
      if (!(await this.saveWithRetries(staffId, NO_TRIES))) {
        throw new Error('The wrong-PIN count could not be cleared.');
      }
    });
  }

  /** The count for showing the lock screen, re-anchored as `reanchor` does, under the lock. */
  async readTries(staffId: string, clock: Clock): Promise<Tries> {
    return exclusive(`tries:${staffId}`, () => this.reanchor(staffId, clock));
  }

  /**
   * The stored count with a wait another page load saved measured from this one's own counter,
   * saved that way so the wait runs out once (a date moved back cannot hold it for ever).
   */
  async reanchor(staffId: string, clock: Clock): Promise<Tries> {
    const stored = await this.tries(staffId);
    const here = anchored(stored, clock);
    if (here !== stored) await this.saveWithRetries(staffId, here);
    return here;
  }

  private async saveWithRetries(staffId: string, tries: Tries): Promise<boolean> {
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
      try {
        await this.saveTries(staffId, tries);
        return true;
      } catch {
        // Try again: a busy store often answers the second time.
      }
    }
    this.unsaved.set(staffId, tries);
    return false;
  }
}
