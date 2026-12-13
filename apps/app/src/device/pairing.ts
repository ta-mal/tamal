import {
  isApiError,
  type PairingCodeInfo,
  type PairRequest,
  type PairResponse,
} from '@tamal/api-client';
import { toBase64Url, uuid7 } from '../lib/bytes';

/**
 * Pairing a tablet with a code from the manager's phone (contract 5.8).
 *
 * - A pairing request is sent again, unchanged, when no answer came: the same code, device id
 *   and retry secret prove it is the same tablet, and the server pairs it again.
 * - `409 device_id_taken`: this id is paired somewhere already; make a new id, same code.
 * - `429 rate_limited` and `503 unavailable`: wait what `Retry-After` says, then go on.
 */

export interface PairingApi {
  lookup(code: string): Promise<PairingCodeInfo>;
  pair(request: PairRequest): Promise<PairResponse>;
}

export interface Waits {
  /** Told before each wait, with the seconds it will last, so the screen can count down. */
  onWait(seconds: number): void;
  sleep(ms: number): Promise<void>;
}

/** One pairing attempt: kept by the screen so "Intentar de nuevo" repeats the same request. */
export interface PairingAttempt {
  code: string;
  deviceId: string;
  retrySecret: string;
}

export function newAttempt(code: string, deviceId: string | null): PairingAttempt {
  return {
    code,
    deviceId: deviceId ?? uuid7(),
    retrySecret: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
  };
}

/** Waits asked by the server before giving up: a flood can last, a person should not wait forever. */
const MAX_WAITS = 8;
/** When the server asks to wait but does not say how long. */
const DEFAULT_WAIT_S = 2;
/**
 * Longer than this, the app does not wait on its own: the screen shows the server's words and
 * "Intentar de nuevo" (a person can leave; a reload would lose nothing, see `PairScreen`).
 */
const MAX_AUTO_WAIT_S = 60;
const MAX_NEW_IDS = 3;

function waitFor(error: unknown): number | null {
  if (!isApiError(error)) return null;
  if (error.code !== 'rate_limited' && error.code !== 'unavailable') return null;
  const seconds = error.retryAfterSeconds ?? DEFAULT_WAIT_S;
  return seconds > MAX_AUTO_WAIT_S ? null : seconds;
}

/** Runs `call`, waiting as the server asks on 429 and 503 (short waits only). */
export async function withServerWaits<T>(call: () => Promise<T>, waits: Waits): Promise<T> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await call();
    } catch (error) {
      const seconds = waitFor(error);
      if (seconds === null || tries >= MAX_WAITS) throw error;
      waits.onWait(seconds);
      await waits.sleep(seconds * 1000);
    }
  }
}

export function lookUp(api: PairingApi, code: string, waits: Waits): Promise<PairingCodeInfo> {
  return withServerWaits(() => api.lookup(code), waits);
}

/**
 * Pairs, and gives the answer with the attempt that got it (its device id may be new).
 * `onNewAttempt` hears each new id and secret before it is sent, so a caller that loses the
 * answer repeats that one, as the contract asks. Throws the last `ApiError` when it cannot.
 */
export async function pair(
  api: PairingApi,
  attempt: PairingAttempt,
  appVersion: string,
  waits: Waits,
  onNewAttempt: (attempt: PairingAttempt) => void | Promise<void> = () => undefined,
): Promise<{ answer: PairResponse; attempt: PairingAttempt }> {
  let current = attempt;
  for (let newIds = 0; ; newIds += 1) {
    const sent = current;
    try {
      const answer = await withServerWaits(
        () =>
          api.pair({
            code: sent.code,
            device_id: sent.deviceId,
            retry_secret: sent.retrySecret,
            platform: 'web',
            app_version: appVersion,
          }),
        waits,
      );
      return { answer, attempt: sent };
    } catch (error) {
      if (!isApiError(error) || error.code !== 'device_id_taken' || newIds >= MAX_NEW_IDS) {
        throw error;
      }
      // The code was not spent: same code, a new id and a new secret for it.
      current = newAttempt(sent.code, null);
      await onNewAttempt(current);
    }
  }
}
