import {
  type ApiClient,
  type CallArgs,
  isApiError,
  type OperationName,
  type ResponseOf,
} from '@tamal/api-client';
import { onlineManager, QueryClient, queryOptions } from '@tanstack/react-query';
import { type Connectivity, connectionStatus } from '../connectivity/connectivity';

/**
 * Server data for the screens that are online only (the ERP): TanStack Query over the app's
 * API client. The POS does not use this: it reads the local database (#142).
 *
 *   const suppliers = useQuery(apiQuery(api, 'listSuppliers', { query: { q } }));
 *
 * The rules that are the same for every screen are set here, once.
 */

/**
 * Try again only when a second try can help: the server did not answer. An answer is final,
 * whatever it says ("you may not", "not found", "that field is wrong").
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return isApiError(error) && error.unreachable && failureCount < 2;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetry,
        // A screen opened again within half a minute shows what it had while it asks again.
        staleTime: 30_000,
      },
      // Never by itself: a create is retried on purpose, with the same idempotency key.
      mutations: { retry: false },
    },
  });
}

/**
 * Queries wait while the server cannot be reached and run again when it can, following the
 * app's own connectivity store instead of the browser's guess.
 */
export function followConnectivity(connectivity: Connectivity): void {
  onlineManager.setEventListener((setOnline) => {
    const update = () => {
      setOnline(connectionStatus(connectivity.getState()) === 'online');
    };
    update();
    return connectivity.subscribe(update);
  });
}

/** Left out entirely when the operation needs nothing: the rule of `api.call`. */
type Rest<K extends OperationName> =
  Partial<CallArgs<K>> extends CallArgs<K> ? [args?: CallArgs<K>] : [args: CallArgs<K>];

/**
 * The options to read one operation of the contract. The key is the operation and what it
 * was asked with, so `queryClient.invalidateQueries({ queryKey: ['listSuppliers'] })` marks
 * every list of suppliers as old after a change.
 */
export function apiQuery<K extends OperationName>(api: ApiClient, name: K, ...rest: Rest<K>) {
  const args = rest[0];
  const { path, query } = (args ?? {}) as { path?: unknown; query?: unknown };
  return queryOptions({
    queryKey: [name, { path: path ?? null, query: query ?? null }] as const,
    queryFn: ({ signal }): Promise<ResponseOf<K>> => {
      // Leaving the screen cancels the request. `Rest<K>` already checked `args` for this
      // operation; the client is called through a looser type only to add the signal.
      const loose = api as unknown as { call(name: K, args: object): Promise<ResponseOf<K>> };
      return loose.call(name, { ...args, signal });
    },
  });
}
