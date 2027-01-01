import { isApiError } from '@tamal/api-client';

/** It may be stored: nothing came back, it cannot be read, or a proxy answered for the server. */
export const noAnswer = (error: unknown): boolean =>
  !isApiError(error) || error.unreachable || error.status >= 500 || error.code === 'bad_response';
