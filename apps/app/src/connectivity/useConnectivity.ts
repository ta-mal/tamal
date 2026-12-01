import { useSyncExternalStore } from 'react';
import { useServices } from '../app/services';
import { type ConnectionStatus, connectionStatus } from './connectivity';

/** 'online', 'offline' (the device has no network) or 'serverUnreachable'. */
export function useConnectionStatus(): ConnectionStatus {
  const { connectivity } = useServices();
  return connectionStatus(useSyncExternalStore(connectivity.subscribe, connectivity.getState));
}
