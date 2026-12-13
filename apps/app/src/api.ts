import { type ApiClient, createApiClient, isApiError } from '@tamal/api-client';
import pkg from '../package.json';
import { observeApi } from './connectivity/connectivity';
import { connectivity } from './connectivity/store';

export const APP_VERSION: string = pkg.version;

/**
 * The API on this page's own origin: the dev server (and later the web host) passes `/v1` on,
 * so the app keeps its own server address and a QR can never point it elsewhere. Every call
 * tells the connectivity store whether the server answered.
 */
export function makeApi(tokens: {
  device?: () => string | null;
  user?: () => string | null | Promise<string | null>;
}): ApiClient {
  const client = createApiClient({
    baseUrl: () => window.location.origin,
    appVersion: APP_VERSION,
    getToken: (scheme) =>
      scheme === 'deviceAuth' ? (tokens.device?.() ?? null) : (tokens.user?.() ?? null),
  });
  return observeApi(client, (reachable) => {
    connectivity.reportApi(reachable);
  });
}

/** True for answers that mean "try later": no network, too slow, busy, or held back. */
export function isTryLater(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.unreachable || error.code === 'rate_limited' || error.code === 'unavailable')
  );
}
