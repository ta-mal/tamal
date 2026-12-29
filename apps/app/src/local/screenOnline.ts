import { offlineNow } from './offlineNow';
import { localSync } from './store';
import type { SyncState } from './sync';

/**
 * TM-2116: the "online" of "Recibe en pantalla": a send reaches a Cocina screen only through the
 * server, so the tablet must reach it AND its pushes must be going through. A push the server
 * keeps failing (a 500, the app too old) leaves the sale on this tablet: the screen never gets
 * it, so the waiter keeps #1130's warning. Stricter than `offlineNow`, which is about printers.
 */
export function pushesGoThrough(state: SyncState, offline: 'network' | 'server' | null): boolean {
  if (offline !== null || !state.active) return false;
  return state.problem === null && state.outbox.problem === null;
}

export function screenOnline(): boolean {
  return pushesGoThrough(localSync.getState(), offlineNow());
}
