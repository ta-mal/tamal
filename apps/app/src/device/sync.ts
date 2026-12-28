import { type ApiClient, isApiError } from '@tamal/api-client';
import type { Paired, Tablet, UnpairedReason } from './tablet';

export type StaffRefresh = 'ok' | 'later' | UnpairedReason;

/**
 * Takes a snapshot and keeps its staff list (with their PIN verifiers) for the lock screen.
 * A `401` means the tablet is no longer paired: `device_revoked` when a manager un-paired it,
 * `unauthenticated` when the server does not know its token; either way it forgets its pairing
 * (contract 5.8). Anything else is tried again later; the PINs it has keep working.
 */
export async function refreshStaff(
  api: ApiClient,
  tablet: Tablet,
  paired: Paired,
): Promise<StaffRefresh> {
  try {
    const snapshot = await api.call('getPosSnapshot', {
      query: { location_id: paired.location.id },
    });
    // #1764: never over a newer list a pull merged while this download was on its way
    // #1768: and only while the tablet is still paired to the location it asked for
    await tablet.replaceStaff(snapshot.staff, snapshot.generated_at, paired.location.id);
    return 'ok';
  } catch (error) {
    const reason = unpairedBy(error);
    if (reason === null) return 'later';
    await tablet.forget(reason);
    return reason;
  }
}

/**
 * The cheapest call the device token can make: one change after the start of the log. Made
 * once at the start of the app, before the local database is open (that can take seconds on a
 * cold start), so "no internet" and "un-paired" show at once (#822). The answer is never used,
 * only whether the server was reached and whether it still accepts the token. An un-pairing
 * forgets the pairing, as in `refreshStaff`. The token is only ever sent, never kept or shown.
 */
export async function checkPaired(
  api: ApiClient,
  tablet: Tablet,
  paired: Paired,
): Promise<StaffRefresh> {
  try {
    await api.call('pullPosChanges', {
      query: { location_id: paired.location.id, cursor: '0', limit: 1 },
    });
    return 'ok';
  } catch (error) {
    const reason = unpairedBy(error);
    if (reason === null) return 'later';
    await tablet.forget(reason);
    return reason;
  }
}

/**
 * Keeps the staff list fresh while the app is open: one refresh now and one every `everyMs`.
 * `onResult` hears each answer until the returned function stops it.
 */
export function startStaffRefresh(options: {
  api: ApiClient;
  tablet: Tablet;
  paired: Paired;
  everyMs: number;
  onResult: (result: StaffRefresh) => void;
}): () => void {
  const { api, tablet, paired, everyMs, onResult } = options;
  let stopped = false;
  const isStopped = () => stopped;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    const result = await refreshStaff(api, tablet, paired);
    if (!stopped) onResult(result);
  };
  const every = () => {
    void refresh();
    timer = setTimeout(every, everyMs);
  };
  void (async () => {
    // A list taken a moment ago (pairing, an earlier start) is still fresh: wait out the rest of
    // its time instead of downloading the whole snapshot again; the sync takes its own (#774).
    const saved = await tablet.loadStaff().catch(() => null);
    if (isStopped()) return;
    const age = saved === null ? Infinity : Date.now() - Date.parse(saved.savedAt);
    const wait = age >= 0 && age < everyMs ? everyMs - age : 0;
    timer = setTimeout(every, wait);
  })();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** The reason a device-token call says this tablet is not paired, else null. */
export function unpairedBy(error: unknown): UnpairedReason | null {
  if (!isApiError(error) || error.status !== 401) return null;
  if (error.code === 'device_revoked') return 'revoked';
  // Only the contract's own answer: a 401 page from a proxy in between must not wipe the token.
  // Only on calls that carry the device token alone: the snapshot and the pull (#142).
  const deviceOnly = error.operation === 'getPosSnapshot' || error.operation === 'pullPosChanges';
  return error.code === 'unauthenticated' && deviceOnly ? 'unknown' : null;
}
