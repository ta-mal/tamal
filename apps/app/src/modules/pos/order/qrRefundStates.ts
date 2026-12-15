import type { QrRefundState } from '@tamal/api-client';

/**
 * What a read of the refunds brings into what the screen holds (#935). A read that began before
 * the tablet asked for a refund is older than the ask: for that payment it changes nothing, so
 * the button never comes back for a moment. `results` has no entry for a payment the read could
 * not reach (offline: the known state stays) and `null` for one the server says has no refund.
 * Only the order's payments (`ids`) are kept.
 */
export function mergeRead(
  before: ReadonlyMap<string, QrRefundState>,
  results: ReadonlyMap<string, QrRefundState | null>,
  ids: readonly string[],
  askedSinceStart: ReadonlySet<string>,
): ReadonlyMap<string, QrRefundState> {
  const next = new Map<string, QrRefundState>();
  for (const id of ids) {
    const answer = askedSinceStart.has(id) ? undefined : results.get(id);
    const state = answer === undefined ? before.get(id) : answer;
    if (state !== null && state !== undefined) next.set(id, state);
  }
  return next;
}

/** The 5-second poll runs only while a payment still on the order waits for the provider. */
export function waitingOn(
  states: ReadonlyMap<string, QrRefundState>,
  ids: readonly string[],
): boolean {
  return ids.some((id) => states.get(id) === 'requested');
}
