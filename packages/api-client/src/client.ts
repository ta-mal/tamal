import { ApiError, clientError, readErrorBody, readRetryAfter } from './errors';
import { type AuthScheme, OPERATION_ACCESS, type OperationAccess } from './generated/contract';
import { type OperationName, operations, type OperationTypes } from './generated/operations';

/**
 * The Tamal API as one typed function.
 *
 *   const api = createApiClient({ baseUrl, getToken, appVersion });
 *   const me = await api.call('getMe');
 *   const item = await api.call('getMenuItem', { path: { id } });
 *   const all = await api.listAll('listMenuItems', { query: { q: 'taco' } });
 *
 * The name picks everything else: the path, the token (`userAuth` or `deviceAuth`), whether an
 * `Idempotency-Key` goes with it, and the types of what goes in and what comes back. A request
 * that fails throws an `ApiError`, whatever the reason. It only needs `fetch`, so it runs the
 * same in a browser, in the Capacitor webview and in the desktop webview.
 */

/** The mock API of `apps/mock-api`: where a development build looks unless told otherwise. */
export const MOCK_API_BASE_URL = 'http://127.0.0.1:8600';

/** An answer that is a file (the .xlsx template), not JSON nor a page some network put in between. */
const A_FILE = /^application\/(?!json)/i;

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Gives the bearer token for a scheme, or null when there is none (the API then answers 401).
 * `userAuth` is the person's session; `deviceAuth` is the token a POS device got when paired.
 * Asked on every call, so it can refresh a session. If it throws, the call fails with that error.
 */
export type TokenProvider = (scheme: AuthScheme) => string | null | Promise<string | null>;

export interface ApiClientConfig {
  /** Where the API lives, without `/v1`. A function is read on every call, so a setting can change it. */
  baseUrl: string | (() => string);
  getToken?: TokenProvider;
  /** Sent as `X-Tamal-App-Version`; below the minimum the API answers `upgrade_required`. */
  appVersion?: string;
  /** How long to wait for an answer before a `timeout` error. Default: 15 seconds. */
  timeoutMs?: number;
  /** For tests, or a platform with its own HTTP stack. Default: the global `fetch`. */
  fetch?: typeof fetch;
}

export interface CallOptions {
  /** Cancels the request; the call then throws an `ApiError` with code `aborted`. */
  signal?: AbortSignal;
  /** For this call only (an upload, a slow report). */
  timeoutMs?: number;
}

/** The operations that accept an `Idempotency-Key`: the creates. */
export type IdempotentOperation = {
  [K in OperationName]: (typeof OPERATION_ACCESS)[K]['idempotencyKey'] extends true ? K : never;
}[OperationName];

/** Nothing when the operation has no such part; optional when every field of it is optional. */
type Part<Name extends string, T> = [T] extends [never]
  ? unknown
  : Partial<T> extends T
    ? Partial<Record<Name, T>>
    : Record<Name, T>;

interface IdempotencyOption {
  /**
   * Sent as `Idempotency-Key`. Use the same key again when you retry the same create (after a
   * timeout, or a second tap on "Guardar") and the API replays its first answer instead of
   * creating twice. Left out, each call gets a new key.
   */
  idempotencyKey?: string;
}

/** What a call takes, besides the operation's name. */
export type CallArgs<K extends OperationName> = Part<'path', OperationTypes[K]['pathParams']> &
  Part<'query', OperationTypes[K]['query']> &
  Part<'body', OperationTypes[K]['body']> &
  (K extends IdempotentOperation ? IdempotencyOption : unknown) &
  CallOptions;

/** The arguments after the name: left out entirely when nothing is required. */
type Rest<K extends OperationName> =
  Partial<CallArgs<K>> extends CallArgs<K> ? [args?: CallArgs<K>] : [args: CallArgs<K>];

export type ResponseOf<K extends OperationName> = OperationTypes[K]['response'];

/** The lists: operations that answer `{ items, next_cursor }` and take a `cursor`. */
export type PagedOperation = {
  [K in OperationName]: OperationTypes[K]['response'] extends { items: readonly unknown[] }
    ? OperationTypes[K]['query'] extends { cursor?: string | null }
      ? K
      : never
    : never;
}[OperationName];

export type ItemOf<K extends PagedOperation> =
  ResponseOf<K> extends { items: readonly (infer T)[] } ? T : never;

export interface ApiClient {
  /** Calls one operation and gives back its answer. Throws an `ApiError` for anything else. */
  call<K extends OperationName>(name: K, ...args: Rest<K>): Promise<ResponseOf<K>>;

  /**
   * A list, one page at a time: sends `next_cursor` back as `cursor` until the list ends.
   *
   *   for await (const page of api.pages('listOrders', { query: { limit: 50 } })) { ... }
   */
  pages<K extends PagedOperation>(
    name: K,
    ...args: Rest<K>
  ): AsyncGenerator<ResponseOf<K>, void, undefined>;

  /** Every item of a list, across all its pages. */
  listAll<K extends PagedOperation>(name: K, ...args: Rest<K>): Promise<ItemOf<K>[]>;
}

/** A key for one create. Works without a secure context, unlike `crypto.randomUUID`. */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40; // UUID version 4
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---- inside: the same call without the per-operation types -----------------------------------

type QueryValue = string | number | boolean | null | undefined;

interface LooseArgs extends CallOptions, IdempotencyOption {
  path?: Record<string, string | number>;
  query?: Record<string, QueryValue | readonly QueryValue[]>;
  body?: unknown;
}

interface Route {
  method: string;
  path: string;
  body: { contentType: string } | null;
}

interface Page {
  items: unknown[];
  next_cursor?: string | null;
}

function buildUrl(baseUrl: string, route: Route, args: LooseArgs): string {
  const path = route.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    // The route names its parameter in snake_case; the generated types key it in camelCase.
    const key = name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
    const value = args.path?.[key];
    if (value === undefined) throw new TypeError(`${route.path} needs path.${key}`);
    return encodeURIComponent(String(value));
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(args.query ?? {})) {
    for (const one of Array.isArray(value) ? value : [value]) {
      // null and undefined mean "not sent": the API applies its default.
      if (one !== null && one !== undefined) search.append(key, String(one));
    }
  }
  const query = search.toString();
  return `${baseUrl.replace(/\/+$/, '')}${path}${query === '' ? '' : `?${query}`}`;
}

type FormValue = Blob | string | number | boolean | null | undefined;

function toFormData(body: unknown): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(body as Record<string, FormValue>)) {
    if (value === null || value === undefined) continue;
    form.append(key, value instanceof Blob ? value : String(value));
  }
  return form;
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  async function send(name: OperationName, args: LooseArgs = {}): Promise<unknown> {
    const route: Route = operations[name];
    const access: OperationAccess = OPERATION_ACCESS[name];
    const baseUrl = typeof config.baseUrl === 'function' ? config.baseUrl() : config.baseUrl;
    const url = buildUrl(baseUrl, route, args);

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (config.appVersion !== undefined) headers['X-Tamal-App-Version'] = config.appVersion;
    if (access.idempotencyKey) {
      headers['Idempotency-Key'] = args.idempotencyKey ?? newIdempotencyKey();
    }
    const token = access.auth === null ? null : await config.getToken?.(access.auth);
    if (typeof token === 'string' && token !== '') headers.Authorization = `Bearer ${token}`;

    let body: string | FormData | undefined;
    if (route.body?.contentType === 'multipart/form-data') {
      body = toFormData(args.body); // fetch adds the Content-Type, with the boundary
    } else if (route.body !== null) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(args.body);
    }

    // One controller for both reasons to stop: the caller's signal and the timeout.
    const controller = new AbortController();
    const cancel = () => {
      controller.abort();
    };
    const stopped = { byTimeout: false };
    const timer = setTimeout(
      () => {
        stopped.byTimeout = true;
        cancel();
      },
      args.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    if (args.signal?.aborted) cancel();
    args.signal?.addEventListener('abort', cancel, { once: true });

    let status: number;
    let ok: boolean;
    let text: string;
    let retryAfter: string | null;
    try {
      const doFetch = config.fetch ?? fetch;
      const response = await doFetch(url, {
        method: route.method,
        headers,
        signal: controller.signal,
        // #1928: an answer never comes from the browser's HTTP cache. A sync pull keeps its URL
        // while the cursor stays put, and Firefox offline answered it from the cache (200 in
        // 0 ms, the old answer): the tablet read that as the server answering.
        cache: 'no-store',
        ...(body === undefined ? {} : { body }),
      });
      ({ status, ok } = response);
      retryAfter = response.headers.get('Retry-After');
      if (ok && A_FILE.test(response.headers.get('Content-Type') ?? '')) {
        return await response.blob();
      }
      text = await response.text();
    } catch (cause) {
      const code = stopped.byTimeout
        ? 'timeout'
        : args.signal?.aborted
          ? 'aborted'
          : 'network_error';
      throw clientError(name, code, { cause });
    } finally {
      clearTimeout(timer);
      args.signal?.removeEventListener('abort', cancel);
    }

    let payload: unknown;
    if (text !== '') {
      try {
        payload = JSON.parse(text);
      } catch (cause) {
        throw clientError(name, 'bad_response', { status, cause });
      }
    }
    if (ok) return payload; // undefined for 204 No Content

    const error = readErrorBody(payload);
    if (error === null) throw clientError(name, 'bad_response', { status });
    throw new ApiError({
      operation: name,
      code: error.code,
      status,
      message: error.message,
      messageEs: error.message_es,
      details: error.details ?? [],
      requestId: error.request_id ?? null,
      retryAfterSeconds: readRetryAfter(retryAfter),
    });
  }

  async function* pages(name: OperationName, args: LooseArgs = {}): AsyncGenerator<Page> {
    let cursor: QueryValue | readonly QueryValue[] = args.query?.cursor;
    for (;;) {
      const page = (await send(name, { ...args, query: { ...args.query, cursor } })) as Page;
      yield page;
      const next = page.next_cursor ?? null;
      if (next === null) return;
      // A server that hands the same cursor back would loop forever.
      if (next === cursor) throw clientError(name, 'bad_response', { status: 200 });
      cursor = next;
    }
  }

  async function listAll(name: OperationName, args?: LooseArgs): Promise<unknown[]> {
    const items: unknown[] = [];
    for await (const page of pages(name, args)) items.push(...page.items);
    return items;
  }

  // The typed surface and the loose inside meet here, once: `Rest<K>` and `ResponseOf<K>`
  // describe exactly what `send` reads and returns for the operation `K`.
  return { call: send, pages, listAll } as unknown as ApiClient;
}
