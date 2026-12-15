import { ApiError, type ApiClient, type Permission } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import { PinAgain } from '../pin/pinSession';
import { canOpenStock, canSeeMovements, sessionApi } from './tabletErp';

const apiError = (code: 'session_expired' | 'unauthenticated' | 'forbidden', status: number) =>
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
    );
    await expect(api.listAll('listStock' as never)).rejects.toBeInstanceOf(ApiError);
    expect(onLock).toHaveBeenCalledWith('Escribe tu PIN de nuevo.');
  });

  it('leaves other errors alone: no lock, the screen says what failed', async () => {
    const onLock = vi.fn();
    const api = sessionApi(
      fakeApi([() => Promise.reject(apiError('forbidden', 403))]),
      { forget: vi.fn() },
      onLock,
    );
    await expect(api.listAll('listStock' as never)).rejects.toBeInstanceOf(ApiError);
    expect(onLock).not.toHaveBeenCalled();
  });
});
