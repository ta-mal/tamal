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

/** The reason a device-token call says this tablet is not paired, else null. */
export function unpairedBy(error: unknown): UnpairedReason | null {
  if (!isApiError(error) || error.status !== 401) return null;
  if (error.code === 'device_revoked') return 'revoked';
  // Only the contract's own answer: a 401 page from a proxy in between must not wipe the token.
  // Only on calls that carry the device token alone: the snapshot and the pull (#142).
  const deviceOnly = error.operation === 'getPosSnapshot' || error.operation === 'pullPosChanges';
  return error.code === 'unauthenticated' && deviceOnly ? 'unknown' : null;
}
