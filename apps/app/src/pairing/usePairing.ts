import { useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import type { PairingState } from './pairing';

/** Whether this device is paired, and to what. Follows the pairing store. */
export function usePairing(): PairingState {
  const { pairing } = useServices();
  return useSyncExternalStore(pairing.subscribe, pairing.getState);
}
