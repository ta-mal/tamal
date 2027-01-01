import {
  type ApiClient,
  type DecimalString,
  type DollarRate,
  isApiError,
  type PinSession,
} from '@tamal/api-client';
import type { LocalDb } from '../db/types';
import type { DollarSettings } from '../modules/pos/pay/dollars';
import { notifyWrite } from './writes';

/**
 * TM-2105 (proposed, recommended default "dolares"; design 08 section 6.2): Caja's "Tipo de
 * cambio del dólar". The server checks who may (`PUT /v1/locations/{id}/dollar-rate`, someone
 * who may reopen), so it needs the network: offline nothing is saved. A manager's own Caja saves
 * with her PIN session; anyone else's with a manager's PIN typed here, as a PIN session of that
 * manager (`POST /v1/pos/sessions`) whose token makes this one call and is then forgotten.
 */

/** Sets (or, with null, turns off) today's rate; `manager`: the PIN session of who allowed it. */
export type DollarRateCall = (rate: string | null, manager?: PinSession) => Promise<DollarRate>;

/**
 * `device`: the tablet's client (starts a PIN session); `own`: the person's PIN session client;
 * `withToken`: a client that calls as the given token (the manager's), held for one call.
 */
export function dollarRateCall(
  device: ApiClient,
  own: ApiClient,
  locationId: string,
  withToken: (token: string) => ApiClient,
): DollarRateCall {
  return async (rate, manager) => {
    // the screen sends only a rate `isUsdRate` takes (`rateTyped`)
    const args = { path: { id: locationId }, body: { rate: rate as DecimalString | null } };
    if (manager === undefined) return own.call('setDollarRate', args);
    const started = await device.call('startPinSession', { body: manager });
    return withToken(started.token).call('setDollarRate', args);
  };
}

export type SaveOutcome = 'offline' | 'refused' | 'failed';

/** What Caja says when a save did not go through: nothing was saved in any case. */
export function saveOutcome(error: unknown): SaveOutcome {
  if (!isApiError(error)) return 'failed';
  if (error.unreachable || error.code === 'rate_limited' || error.code === 'unavailable') {
    return 'offline';
  }
  if (error.status === 403 || error.status === 401) return 'refused';
  return 'failed';
}

/** The tablet's settings as far as dollars go (`PosSettings`), or null before a snapshot. */
export async function readDollarSettings(db: LocalDb): Promise<DollarSettings | null> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'settings'`);
  if (row === undefined) return null;
  return JSON.parse(String(row.value)) as DollarSettings;
}

/**
 * The server's answer in the tablet's settings at once, so Cobrar offers "Dólares" before the
 * next pull (which brings the same `settings` change). The other settings stay as they are.
 */
export async function applyDollarRate(db: LocalDb, rate: DollarRate): Promise<void> {
  const [row] = await db.query(`SELECT value FROM local_state WHERE key = 'settings'`);
  const settings = row === undefined ? {} : (JSON.parse(String(row.value)) as object);
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO local_state (key, value) VALUES ('settings', ?)`,
      params: [JSON.stringify({ ...settings, dollar_rate: rate })],
    },
  ]);
  notifyWrite();
}
