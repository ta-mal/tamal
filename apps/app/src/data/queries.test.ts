import { type ApiClient, ApiError, type ApiErrorCode } from '@tamal/api-client';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { apiQuery, shouldRetry } from './queries';

function apiError(code: ApiErrorCode, status = 0): ApiError {
  return new ApiError({ operation: 'getMe', code, status, message: code, messageEs: code });
}

describe('shouldRetry', () => {
  it('tries again when the server did not answer, twice at most', () => {
    expect(shouldRetry(0, apiError('network_error'))).toBe(true);
    expect(shouldRetry(1, apiError('timeout'))).toBe(true);
    expect(shouldRetry(2, apiError('network_error'))).toBe(false);
  });

  it('takes an answer from the server as final', () => {
    expect(shouldRetry(0, apiError('forbidden', 403))).toBe(false);
    expect(shouldRetry(0, apiError('not_found', 404))).toBe(false);
    expect(shouldRetry(0, apiError('bad_response', 502))).toBe(false);
  });

  it('does not retry a bug', () => {
    expect(shouldRetry(0, new TypeError('undefined is not a function'))).toBe(false);
  });
});

describe('apiQuery', () => {
  it('keys a query by its operation and what it was asked with', () => {
    const api = { call: vi.fn() } as unknown as ApiClient;
    expect(apiQuery(api, 'getMe').queryKey).toEqual(['getMe', { path: null, query: null }]);
    expect(apiQuery(api, 'listMenuItems', { query: { q: 'taco' } }).queryKey).toEqual([
      'listMenuItems',
      { path: null, query: { q: 'taco' } },
    ]);
    expect(apiQuery(api, 'getMenuItem', { path: { id: 'abc' } }).queryKey).toEqual([
      'getMenuItem',
      { path: { id: 'abc' }, query: null },
    ]);
  });

  it('calls the operation with its arguments and a signal that cancels it', async () => {
    const call = vi.fn<(name: string, args: object) => Promise<unknown>>(() =>
      Promise.resolve({ items: [] }),
    );
    const api = { call } as unknown as ApiClient;
    const client = new QueryClient();
    const data = await client.query(apiQuery(api, 'listMenuItems', { query: { q: 'taco' } }));
    expect(data).toEqual({ items: [] });
    expect(call).toHaveBeenCalledOnce();
    const [name, args] = call.mock.calls[0] ?? [];
    expect(name).toBe('listMenuItems');
    expect(args).toMatchObject({ query: { q: 'taco' } });
    expect((args as { signal?: unknown }).signal).toBeInstanceOf(AbortSignal);
  });
});
