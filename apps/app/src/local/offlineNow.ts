import { connectionStatus } from '../connectivity/connectivity';
import { connectivity } from '../connectivity/store';
import { localSync } from './store';
import { syncStatus } from './sync';

/**
 * TM-1563: whether the device has no way to the server right now: no network, a call that could
 * not reach it (the device may still say "online"), or a sync that could not get through.
 */
export function offlineNow(): boolean {
  return (
    syncStatus(localSync.getState()) === 'offline' ||
    connectionStatus(connectivity.getState()) !== 'online'
  );
}
