import { type ApiClient, type ApiError, isApiError } from '@tamal/api-client';

/**
 * Whether the app can talk to the server, for the whole app.
 *
 * Two facts, because they fail differently:
 * - `network`: what the device says. "Offline" is reliable; "online" only means there is a
 *   network, not that the server answers (a café wifi with a login page says "online").
 * - `api`: what the last call to the API showed. Every call made through the app's client
 *   reports here by itself (`observeApi`, wired in `api.ts`), so nothing has to remember to.
 *
 * While the server is not answering, a small call is retried with growing pauses until it
 * does. A store outside React: #142's sync loop can subscribe to it too.
 */

export interface ConnectivityState {
  network: 'online' | 'offline';
  api: 'unknown' | 'reachable' | 'unreachable';
}

/** The one word the screen needs. */
export type ConnectionStatus = 'online' | 'offline' | 'serverUnreachable';

export function connectionStatus(state: ConnectivityState): ConnectionStatus {
  if (state.network === 'offline') return 'offline';
  // Unknown counts as online: a warning must not flash before the first call answers.
  return state.api === 'unreachable' ? 'serverUnreachable' : 'online';
}

export interface Connectivity {
  getState: () => ConnectivityState;
  subscribe: (listener: () => void) => () => void;
  /**
   * What a call to the API showed, and when the call went out (`monotonicNow`). `observeApi`
   * calls it; nothing else needs to.
   */
  reportApi: (reachable: boolean, startedAt?: number) => void;
  /** Starts listening to the device and to the app coming back to the front. */
  start: () => () => void;
  /** Asks the server now, without waiting for the next retry. */
  checkNow: () => void;
}

export interface ConnectivityOptions {
  /**
   * A cheap call to the API, made through a client wrapped by `observeApi`. Its result is
   * ignored here: the wrapper already reported whether the server answered.
   */
  probe: () => Promise<unknown>;
  /** The pauses between retries while the server does not answer; the last one repeats. */
  retryDelaysMs?: readonly number[];
}

const RETRY_DELAYS_MS = [2000, 5000, 10_000, 20_000, 30_000] as const;

/**
 * TM-1568: a clock only for "which came first" in this app session. It never goes back when
 * someone sets the device's clock (`Date.now()` does), so a fresh call never reads as late.
 */
export function monotonicNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

/** The device says it has no network. Outside a browser the property does not exist: not offline. */
function deviceSaysOffline(): boolean {
  return typeof navigator !== 'undefined' && 'onLine' in navigator && !navigator.onLine;
}

export function createConnectivity(options: ConnectivityOptions): Connectivity {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const listeners = new Set<() => void>();
  let state: ConnectivityState = {
    network: deviceSaysOffline() ? 'offline' : 'online',
    api: 'unknown',
  };
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let probing = false;
  /** When the device last said it had no network (`monotonicNow`, never the device's clock). */
  let offlineSince = state.network === 'offline' ? monotonicNow() : -Infinity;

  function set(next: ConnectivityState): void {
    if (next.network === state.network && next.api === state.api) return;
    state = next;
    for (const listener of listeners) listener();
  }

  function stopRetrying(): void {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  function probe(): void {
    if (probing) return;
    probing = true;
    stopRetrying();
    void options
      .probe()
      .catch(() => undefined)
      .finally(() => {
        probing = false;
        // Still down after this try: wait a little longer each time, then try again.
        if (state.api === 'unreachable' && state.network === 'online') scheduleRetry();
      });
  }

  function scheduleRetry(): void {
    if (retryTimer !== undefined || probing) return;
    const delay = delays[Math.min(retries, delays.length - 1)] ?? 30_000;
    retries += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      probe();
    }, delay);
  }

  function reportApi(reachable: boolean, startedAt?: number): void {
    if (reachable) {
      retries = 0;
      stopRetrying();
      // An answer from the server proves there is a network, whatever the device claims.
      // TM-1563: except the late answer to a call that went out before the device said
      // "offline" (the Wi-Fi went while it was on its way): it does not undo that, or the outage
      // reads as "the server does not answer" and the printers are blamed for it. A call made
      // after the device said so that gets an answer proves the device wrong.
      const late = deviceSaysOffline() && (startedAt ?? -Infinity) <= offlineSince;
      set({ network: late ? 'offline' : 'online', api: 'reachable' });
    } else {
      set({ ...state, api: 'unreachable' });
      if (state.network === 'online') scheduleRetry();
    }
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    reportApi,

    checkNow: probe,

    start() {
      const onOnline = () => {
        set({ ...state, network: 'online' });
        retries = 0;
        probe();
      };
      const onOffline = () => {
        stopRetrying();
        offlineSince = monotonicNow();
        set({ ...state, network: 'offline' });
      };
      // Back from the background (a tablet waking up): what was true before may not be now.
      const onVisible = () => {
        if (document.visibilityState === 'visible' && state.network === 'online') probe();
      };
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      document.addEventListener('visibilitychange', onVisible);
      // TM-1568: the device may have changed since the store was made (a tablet that boots
      // before its Wi-Fi connects, the `online` event fired before this ran): read it again.
      if (deviceSaysOffline()) {
        if (state.network === 'online') onOffline();
      } else if (state.network === 'offline') {
        onOnline();
      }
      return () => {
        stopRetrying();
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        document.removeEventListener('visibilitychange', onVisible);
      };
    },
  };
}

/**
 * Whether an error means the server is not really there: no answer, too slow, "unavailable"
 * (503, busy or deploying), or a proxy's error page in its place (502, 504).
 */
export function serverDown(error: ApiError): boolean {
  return (
    error.unreachable ||
    error.code === 'unavailable' ||
    (error.code === 'bad_response' && error.status >= 500)
  );
}

/**
 * The same client, telling `report` what each call showed: true when the server answered
 * (even with an error of its own), false when it could not be reached or is down. A call the
 * app itself cancelled says nothing.
 */
export function observeApi(
  client: ApiClient,
  report: (reachable: boolean, startedAt: number) => void,
): ApiClient {
  function note(error: unknown, startedAt: number): void {
    if (isApiError(error) && error.code !== 'aborted') report(!serverDown(error), startedAt);
  }
  async function seen<T>(startedAt: number, answer: Promise<T>): Promise<T> {
    try {
      const value = await answer;
      report(true, startedAt);
      return value;
    } catch (error) {
      note(error, startedAt);
      throw error;
    }
  }
  async function* seenPages<T>(startedAt: number, pages: AsyncGenerator<T, void, undefined>) {
    // TM-1568: each page is its own call, timed from when it was asked for (the loop asks for
    // the next one when it resumes), so a later page that arrives after an `offline` event is
    // not read as late for the first page's time.
    let askedAt = startedAt;
    try {
      for await (const page of pages) {
        report(true, askedAt);
        yield page;
        askedAt = monotonicNow();
      }
    } catch (error) {
      note(error, startedAt);
      throw error;
    }
  }
  // The typed surface is the client's own; these wrappers pass its arguments through untouched.
  const loose = client as unknown as {
    call: (...args: unknown[]) => Promise<unknown>;
    pages: (...args: unknown[]) => AsyncGenerator<unknown, void, undefined>;
    listAll: (...args: unknown[]) => Promise<unknown>;
  };
  return {
    call: (...args: unknown[]) => seen(monotonicNow(), loose.call(...args)),
    pages: (...args: unknown[]) => seenPages(monotonicNow(), loose.pages(...args)),
    listAll: (...args: unknown[]) => seen(monotonicNow(), loose.listAll(...args)),
  } as unknown as ApiClient;
}
