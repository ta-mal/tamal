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
    await tablet.saveStaff(snapshot.staff, snapshot.generated_at);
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
    const result = await joinRefresh(tablet, paired.location.id, () =>
      refreshStaff(api, tablet, paired),
    );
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

/** Refreshes in flight, so a second caller for the same tablet and place joins the first. */
const inFlight = new WeakMap<Tablet, Map<string, Promise<StaffRefresh>>>();

function joinRefresh(
  tablet: Tablet,
  locationId: string,
  run: () => Promise<StaffRefresh>,
): Promise<StaffRefresh> {
  const map = inFlight.get(tablet) ?? new Map<string, Promise<StaffRefresh>>();
  inFlight.set(tablet, map);
  const running = map.get(locationId);
  if (running !== undefined) return running;
  const p = run().finally(() => map.delete(locationId));
  map.set(locationId, p);
  return p;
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
