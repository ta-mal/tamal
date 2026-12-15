import { ApiError, type ApiClient, type Permission } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import { PinAgain } from '../pin/pinSession';
import { canOpenStock, canSeeMovements, sessionApi } from './tabletErp';

const apiError = (
  code: 'session_expired' | 'unauthenticated' | 'forbidden' | 'device_revoked',
  status: number,
) =>
  new ApiError({
    operation: 'listStock',
    status,
    code,
    message: code,
    messageEs: 'Escribe tu PIN de nuevo.',
  });

/** An api whose `listAll` and `call` run the given steps, one per try. */
function fakeApi(steps: (() => Promise<unknown>)[]): ApiClient {
  const next = () => {
    const step = steps.shift();
    if (step === undefined) throw new Error('no step left');
    return step();
  };
  return { call: next, listAll: next, pages: vi.fn() } as unknown as ApiClient;
}

describe('what a PIN session may open of the stock screen', () => {
  it('opens for whoever holds inventory.read, and only them', () => {
    expect(canOpenStock(['inventory.read'])).toBe(true);
    expect(canOpenStock(['pos.sell', 'inventory.count', 'inventory.waste'])).toBe(false);
    expect(canOpenStock([])).toBe(false);
  });

  it('shows movements only to whoever holds costing.read', () => {
    const kitchen: Permission[] = ['inventory.read'];
    expect(canSeeMovements(kitchen)).toBe(false);
    expect(canSeeMovements([...kitchen, 'costing.read'])).toBe(true);
  });
});

describe('the PIN session behind a back-office call', () => {
  it('asks for a new token once when the session token ran out, and gives the second answer', async () => {
    const forget = vi.fn();
    const onLock = vi.fn();
    const api = sessionApi(
      fakeApi([() => Promise.reject(apiError('session_expired', 401)), () => Promise.resolve([1])]),
      { forget },
      onLock,
      () => false,
    );
    expect(await api.listAll('listStock' as never)).toEqual([1]);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('locks the tablet when the session is over for good', async () => {
    const onLock = vi.fn();
    const api = sessionApi(
      fakeApi([
        () => Promise.reject(apiError('session_expired', 401)),
        () => Promise.reject(apiError('session_expired', 401)),
      ]),
      { forget: vi.fn() },
      onLock,
      () => false,
    );
    await expect(api.listAll('listStock' as never)).rejects.toBeInstanceOf(ApiError);
    expect(onLock).toHaveBeenCalledWith('Escribe tu PIN de nuevo.');
  });

  it('locks the tablet when the PIN is asked for again', async () => {
    const onLock = vi.fn();
    const api = sessionApi(
      fakeApi([() => Promise.reject(new PinAgain('Escribe tu PIN de nuevo.'))]),
      { forget: vi.fn() },
      onLock,
      () => false,
    );
    await expect(api.call('getMe')).rejects.toBeInstanceOf(PinAgain);
    expect(onLock).toHaveBeenCalledWith('Escribe tu PIN de nuevo.');
  });

  it('locks on any 401, so the screen never waits on a sign-in that is gone', async () => {
    const onLock = vi.fn();
    const api = sessionApi(
      fakeApi([() => Promise.reject(apiError('unauthenticated', 401))]),
      { forget: vi.fn() },
      onLock,
      () => false,
    );
    await expect(api.listAll('listStock' as never)).rejects.toBeInstanceOf(ApiError);
    expect(onLock).toHaveBeenCalledWith('Escribe tu PIN de nuevo.');
  });

  it('unpairs, and does not lock, when the server says the tablet was revoked (#924)', async () => {
    const onLock = vi.fn();
    const onDeviceError = vi.fn(() => true);
    const revoked = apiError('device_revoked', 401);
    const api = sessionApi(
      fakeApi([() => Promise.reject(revoked)]),
      { forget: vi.fn() },
      onLock,
      onDeviceError,
    );
    await expect(api.listAll('listStock' as never)).rejects.toBe(revoked);
    expect(onDeviceError).toHaveBeenCalledWith(revoked);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('wraps pages like the other calls: a new token once, a lock when the PIN is over (#924)', async () => {
    const forget = vi.fn();
    const onLock = vi.fn();
    const page = { items: [1], next_cursor: null };
    const inner = {
      call: vi.fn(),
      listAll: vi.fn(),
      pages: vi.fn(async function* () {
        await Promise.resolve();
        yield page;
      }),
    } as unknown as ApiClient;
    let first = true;
    (inner.pages as unknown as ReturnType<typeof vi.fn>).mockImplementation(async function* () {
      await Promise.resolve();
      if (first) {
        first = false;
        throw apiError('session_expired', 401);
      }
      yield page;
    });
    const api = sessionApi(inner, { forget }, onLock, () => false);
    const seen: unknown[] = [];
    for await (const each of api.pages('listStock' as never)) seen.push(each);
    expect(seen).toEqual([page]);
    expect(forget).toHaveBeenCalledTimes(1);

    const dead = sessionApi(
      {
        ...inner,
        pages: async function* () {
          await Promise.resolve();
          yield* [];
          throw apiError('unauthenticated', 401);
        },
      },
      { forget: vi.fn() },
      onLock,
      () => false,
    );
    await expect(
      (async () => {
        for await (const each of dead.pages('listStock' as never)) seen.push(each);
      })(),
    ).rejects.toBeInstanceOf(ApiError);
    expect(onLock).toHaveBeenCalledWith('Escribe tu PIN de nuevo.');
  });

  it('walks several pages, each asked from the cursor the last one gave (#935)', async () => {
    const asked: unknown[] = [];
    const inner = {
      call: vi.fn(),
      listAll: vi.fn(),
      pages: vi.fn(async function* (_name: unknown, args: { query: { cursor?: string } }) {
        await Promise.resolve();
        asked.push(args.query.cursor);
        const next = { undefined: 'a', a: 'b', b: null }[String(args.query.cursor)] ?? null;
        yield { items: [String(args.query.cursor)], next_cursor: next };
      }),
    } as unknown as ApiClient;
    const api = sessionApi(inner, { forget: vi.fn() }, vi.fn(), () => false);
    const seen: unknown[] = [];
    for await (const each of api.pages('listStock' as never)) seen.push(each);
    expect(asked).toEqual([undefined, 'a', 'b']);
    expect(seen).toHaveLength(3);
  });

  it('throws bad_response when a page gives the cursor it was asked from, like the client (#935)', async () => {
    const inner = {
      call: vi.fn(),
      listAll: vi.fn(),
      pages: vi.fn(async function* (_name: unknown, args: { query: { cursor?: string } }) {
        await Promise.resolve();
        yield { items: [1], next_cursor: args.query.cursor ?? 'a' };
      }),
    } as unknown as ApiClient;
    const onLock = vi.fn();
    const api = sessionApi(inner, { forget: vi.fn() }, onLock, () => false);
    const seen: unknown[] = [];
    const walk = async () => {
      for await (const each of api.pages('listStock' as never)) seen.push(each);
    };
    await expect(walk()).rejects.toMatchObject({ code: 'bad_response' });
    // The first page was given, the second said the same cursor again: the loop ends in an error.
    expect(seen).toHaveLength(2);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('leaves other errors alone: no lock, the screen says what failed', async () => {
    const onLock = vi.fn();
    const api = sessionApi(
      fakeApi([() => Promise.reject(apiError('forbidden', 403))]),
      { forget: vi.fn() },
      onLock,
      () => false,
    );
    await expect(api.listAll('listStock' as never)).rejects.toBeInstanceOf(ApiError);
    expect(onLock).not.toHaveBeenCalled();
  });
});
