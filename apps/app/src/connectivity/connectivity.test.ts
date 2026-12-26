import { type ApiClient, ApiError, type ApiErrorCode } from '@tamal/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionStatus, createConnectivity, observeApi } from './connectivity';

function apiError(code: ApiErrorCode, status = 0): ApiError {
  return new ApiError({ operation: 'getMe', code, status, message: code, messageEs: code });
}

describe('connectionStatus', () => {
  it('is offline when the device says so, whatever was known about the server', () => {
    expect(connectionStatus({ network: 'offline', api: 'reachable' })).toBe('offline');
  });

  it('is online until a call shows otherwise, so nothing flashes at start', () => {
    expect(connectionStatus({ network: 'online', api: 'unknown' })).toBe('online');
  });

  it('tells a server that does not answer apart from having no network', () => {
    expect(connectionStatus({ network: 'online', api: 'unreachable' })).toBe('serverUnreachable');
  });
});

describe('the connectivity store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('follows what calls to the API show, and tells its listeners once per change', () => {
    const connectivity = createConnectivity({ probe: () => Promise.resolve() });
    const listener = vi.fn();
    connectivity.subscribe(listener);

    connectivity.reportApi(true);
    connectivity.reportApi(true);
    expect(connectivity.getState().api).toBe('reachable');
    expect(listener).toHaveBeenCalledTimes(1);

    connectivity.reportApi(false);
    expect(connectionStatus(connectivity.getState())).toBe('serverUnreachable');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps asking, with longer pauses, until the server answers', async () => {
    let up = false;
    const probe = vi.fn(() => {
      connectivity.reportApi(up);
      return up ? Promise.resolve() : Promise.reject(apiError('network_error'));
    });
    const connectivity = createConnectivity({ probe, retryDelaysMs: [1000, 3000] });

    connectivity.reportApi(false);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2999);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    // The last pause repeats.
    await vi.advanceTimersByTimeAsync(3000);
    expect(probe).toHaveBeenCalledTimes(3);

    up = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(probe).toHaveBeenCalledTimes(4);
    expect(connectionStatus(connectivity.getState())).toBe('online');

    // Back: nothing more to ask.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(4);
  });

  it('asks at once when told to, and never twice at the same time', async () => {
    let finish: () => void = () => undefined;
    const probe = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const connectivity = createConnectivity({ probe });
    connectivity.checkNow();
    connectivity.checkNow();
    expect(probe).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    connectivity.checkNow();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('an answer from the server means there is a network (but a late one, below)', () => {
    const connectivity = createConnectivity({ probe: () => Promise.resolve() });
    connectivity.reportApi(false);
    connectivity.reportApi(true);
    expect(connectivity.getState()).toEqual({ network: 'online', api: 'reachable' });
  });

  it('a late answer while the device says offline does not undo it (TM-1563)', () => {
    // The Wi-Fi went while a call was on its way: its answer lands after the `offline` event.
    vi.stubGlobal('navigator', { onLine: false });
    try {
      const connectivity = createConnectivity({ probe: () => Promise.resolve() });
      expect(connectivity.getState().network).toBe('offline');
      connectivity.reportApi(true, performance.now() - 1000);
      expect(connectivity.getState()).toEqual({ network: 'offline', api: 'reachable' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('an answer to a call made after the device said offline proves a network (TM-1563)', () => {
    // `navigator.onLine` can be wrong: a call that went out after it said so and got an answer
    // shows there is a network, so sync is not held back waiting for an `online` event.
    vi.useFakeTimers({ now: 1_000_000 });
    vi.stubGlobal('navigator', { onLine: false });
    try {
      const connectivity = createConnectivity({ probe: () => Promise.resolve() });
      connectivity.reportApi(true, performance.now() + 500);
      expect(connectivity.getState()).toEqual({ network: 'online', api: 'reachable' });
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('after the Wi-Fi drops, only answers to calls made before it are late (TM-1563)', () => {
    // The device starts online; the `offline` event comes while a call is on its way.
    vi.useFakeTimers({ now: 2_000_000 });
    const device = { onLine: true };
    vi.stubGlobal('navigator', device);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    try {
      const connectivity = createConnectivity({ probe: () => Promise.resolve() });
      const stop = connectivity.start();
      const before = performance.now();
      vi.advanceTimersByTime(1000);
      device.onLine = false;
      window.dispatchEvent(new Event('offline'));
      expect(connectivity.getState().network).toBe('offline');

      connectivity.reportApi(true, before);
      expect(connectivity.getState()).toEqual({ network: 'offline', api: 'reachable' });

      vi.advanceTimersByTime(1000);
      connectivity.reportApi(true, performance.now());
      expect(connectivity.getState()).toEqual({ network: 'online', api: 'reachable' });
      stop();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  /** A device that starts online, with the browser's `online`/`offline` events. */
  function onDevice(onLine: boolean) {
    const device = { onLine };
    vi.stubGlobal('navigator', device);
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    return device;
  }

  it('a device clock set back while offline does not make a fresh call read as late (TM-1568)', async () => {
    const device = onDevice(true);
    try {
      const connectivity = createConnectivity({ probe: () => Promise.resolve() });
      const stop = connectivity.start();
      vi.advanceTimersByTime(1000);
      device.onLine = false;
      window.dispatchEvent(new Event('offline'));
      // Someone sets the tablet's clock back an hour; a call goes out after that and is answered.
      vi.setSystemTime(Date.now() - 3_600_000);
      vi.advanceTimersByTime(1000);
      const api = observeApi(
        { call: () => Promise.resolve({}) } as unknown as ApiClient,
        connectivity.reportApi,
      );
      await api.call('getMe');
      expect(connectivity.getState()).toEqual({ network: 'online', api: 'reachable' });
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('the Wi-Fi came up before the app listened: start() reads the device again (TM-1568)', () => {
    const device = onDevice(false);
    try {
      const probe = vi.fn(() => Promise.resolve());
      const connectivity = createConnectivity({ probe });
      expect(connectivity.getState().network).toBe('offline');
      // The `online` event fired before `start()` ran: nothing will tell the store again.
      device.onLine = true;
      const stop = connectivity.start();
      expect(connectivity.getState().network).toBe('online');
      expect(probe).toHaveBeenCalledTimes(1);
      stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('each page of a listing is timed from when it was asked for (TM-1568)', async () => {
    const report = vi.fn();
    const api = observeApi(
      {
        pages: async function* () {
          yield await Promise.resolve(1);
          yield await Promise.resolve(2);
        },
      } as unknown as ApiClient,
      report,
    );
    const pages = api.pages('listMenuItems');
    await pages.next();
    vi.advanceTimersByTime(5000);
    await pages.next();
    const [first, second] = report.mock.calls.map((call) => call[1] as number);
    expect((second ?? 0) - (first ?? 0)).toBe(5000);
  });
});

describe('observeApi', () => {
  function clientThat(answer: () => Promise<unknown>): ApiClient {
    return {
      call: answer,
      listAll: answer,
      pages: async function* () {
        yield await answer();
      },
    } as unknown as ApiClient;
  }

  it('reports a server that answered, and passes the answer through', async () => {
    const report = vi.fn();
    const api = observeApi(
      clientThat(() => Promise.resolve({ ok: true })),
      report,
    );
    await expect(api.call('getMe')).resolves.toEqual({ ok: true });
    expect(report).toHaveBeenCalledWith(true, expect.any(Number));
  });

  it('counts an error from the server as an answer: it is there', async () => {
    const report = vi.fn();
    const api = observeApi(
      clientThat(() => Promise.reject(apiError('forbidden', 403))),
      report,
    );
    await expect(api.call('getMe')).rejects.toThrow(ApiError);
    expect(report).toHaveBeenCalledWith(true, expect.any(Number));
  });

  it.each(['network_error', 'timeout'] as const)('reports %s as unreachable', async (code) => {
    const report = vi.fn();
    const api = observeApi(
      clientThat(() => Promise.reject(apiError(code))),
      report,
    );
    await expect(api.listAll('listMenuItems')).rejects.toThrow(ApiError);
    expect(report).toHaveBeenCalledWith(false, expect.any(Number));
  });

  it.each([
    ['unavailable', 503],
    ['bad_response', 502],
    ['bad_response', 504],
  ] as const)(
    'reports %s (%i) as unreachable: the server is down or deploying',
    async (code, status) => {
      const report = vi.fn();
      const api = observeApi(
        clientThat(() => Promise.reject(apiError(code, status))),
        report,
      );
      await expect(api.call('getMe')).rejects.toThrow(ApiError);
      expect(report).toHaveBeenCalledWith(false, expect.any(Number));
    },
  );

  it('counts a strange answer that is not a server failure as an answer', async () => {
    const report = vi.fn();
    const api = observeApi(
      clientThat(() => Promise.reject(apiError('bad_response', 200))),
      report,
    );
    await expect(api.call('getMe')).rejects.toThrow(ApiError);
    expect(report).toHaveBeenCalledWith(true, expect.any(Number));
  });

  it('says nothing about a call the app cancelled itself', async () => {
    const report = vi.fn();
    const api = observeApi(
      clientThat(() => Promise.reject(apiError('aborted'))),
      report,
    );
    await expect(api.call('getMe')).rejects.toThrow(ApiError);
    expect(report).not.toHaveBeenCalled();
  });

  it('reports each page of a list as it arrives', async () => {
    const report = vi.fn();
    const api = observeApi(
      clientThat(() => Promise.resolve({ items: [], next_cursor: null })),
      report,
    );
    const pages = [];
    for await (const page of api.pages('listMenuItems')) pages.push(page);
    expect(pages).toHaveLength(1);
    expect(report).toHaveBeenCalledWith(true, expect.any(Number));
  });
});
