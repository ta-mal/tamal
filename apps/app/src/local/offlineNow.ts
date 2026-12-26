import { connectionStatus } from '../connectivity/connectivity';
import { connectivity } from '../connectivity/store';
import { localSync } from './store';
import { syncStatus } from './sync';

/**
 * TM-1563: how the device is cut off from the server right now. `network`: the device has no
 * network at all, so a printer on the restaurant's Wi-Fi is out of reach too. `server`: there is
 * a network but a call or a sync could not reach the server (the device may still say "online");
 * the printers may still answer. Null: the server answers.
 */
export function offlineNow(): 'network' | 'server' | null {
  const link = connectivity.getState();
  if (connectionStatus(link) === 'offline') return 'network';
  if (connectionStatus(link) !== 'online' || syncStatus(localSync.getState()) === 'offline') {
    return 'server';
  }
  return null;
}
