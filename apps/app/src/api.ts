import { createApiClient } from '@tamal/api-client';
import { getApiBaseUrl } from './config';

/**
 * The app's API client. The calls and their types come from the contract, through
 * `@tamal/api-client`: nothing about the API is typed by hand in the app.
 *
 * The proof has no login and no paired device yet, so it sends no token and the mock answers
 * as the owner. The shell (#139) gives `getToken` the session and the device token.
 */
export const api = createApiClient({
  baseUrl: getApiBaseUrl,
  appVersion: '0.1.0',
  timeoutMs: 8000,
});
