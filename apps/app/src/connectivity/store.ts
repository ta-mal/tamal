import { createApiClient } from '@tamal/api-client';
import { useSyncExternalStore } from 'react';
import { APP_VERSION } from '../appVersion';
import { type ConnectivityState, createConnectivity, observeApi } from './connectivity';

/**
 * The app's one connectivity store. Every client `makeApi` builds reports to it, and while the
 * server does not answer it asks `GET /v1/health` (no token) until it does. `App` starts it.
 */
export const connectivity = createConnectivity({
  probe: () => health.call('getHealth'),
});

const health = observeApi(
  createApiClient({
    baseUrl: () => window.location.origin,
    appVersion: APP_VERSION,
    getToken: () => null,
  }),
  (reachable, startedAt) => {
    connectivity.reportApi(reachable, startedAt);
  },
);

export function useConnectivity(): ConnectivityState {
  return useSyncExternalStore(connectivity.subscribe, connectivity.getState);
}
