import { type ApiClient, createApiClient, isApiError } from '@tamal/api-client';
import pkg from '../package.json';

export const APP_VERSION: string = pkg.version;

/**
 * The API on this page's own origin: the dev server (and later the web host) passes `/v1` on,
 * so the app keeps its own server address and a QR can never point it elsewhere.
 */
export function makeApi(tokens: {
  device?: () => string | null;
  user?: () => string | null | Promise<string | null>;
}): ApiClient {
  return createApiClient({
    baseUrl: () => window.location.origin,
    appVersion: APP_VERSION,
    getToken: (scheme) =>
      scheme === 'deviceAuth' ? (tokens.device?.() ?? null) : (tokens.user?.() ?? null),
  });
}

/** True for answers that mean "try later": no network, too slow, busy, or held back. */
export function isTryLater(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.unreachable || error.code === 'rate_limited' || error.code === 'unavailable')
  );
}
