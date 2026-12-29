import { ApiError, type ApiErrorCode, type Staff } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import type { Account } from '../manager/account';
import { ManagerHold, resetFailure, resettable, resetPinProblem } from './resetPinRules';

// #1990 "pin-cuenta" (proposed, recommended default, waiter loop r97): a manager signs in with
// their own account on the tablet, gives a locked-out person a new PIN, and the session ends.

const HERE = 'loc-centro';
const row = (over: Partial<Staff>): Staff => ({
  id: 'x',
  display_name: 'X',
  role: 'waiter',
  location_ids: [HERE],
  is_active: true,
  has_pin: true,
  editable: true,
  version: 1,
  ...over,
});

describe('who the manager may give a new PIN (#1990)', () => {
  const staff = [
    row({ id: 'beto', display_name: 'Beto' }),
    row({ id: 'ana', display_name: 'Ana' }),
    row({ id: 'laura', display_name: 'Laura', role: 'manager', editable: false }),
    row({ id: 'gone', display_name: 'Chuy', is_active: false }),
    row({ id: 'away', display_name: 'Rosa', location_ids: ['loc-norte'] }),
    row({ id: 'both', display_name: 'Pepe', location_ids: ['loc-norte', HERE] }),
  ];

  it('lists only active people of this location the account may change, by name', () => {
    expect(resettable(staff, HERE, null).map((p) => p.id)).toEqual(['ana', 'beto', 'both']);
  });

  it('puts the locked person first', () => {
    expect(resettable(staff, HERE, 'beto').map((p) => p.id)).toEqual(['beto', 'ana', 'both']);
  });

  it('never lists a locked person the account may not change', () => {
    expect(resettable(staff, HERE, 'laura').map((p) => p.id)).toEqual(['ana', 'beto', 'both']);
  });
});

describe('the new PIN, typed twice (#1990)', () => {
  it('takes 4 to 6 digits typed the same twice', () => {
    expect(resetPinProblem('4821', '4821')).toBeNull();
    expect(resetPinProblem('482193', '482193')).toBeNull();
  });

  it('says what is wrong with the admin words', () => {
    expect(resetPinProblem('48', '48')).toBe('El PIN lleva de 4 a 6 números.');
    expect(resetPinProblem('4821', '4812')).toBe(
      'Los dos PIN no son iguales. Escríbelos otra vez.',
    );
  });
});

describe('what a failed save says (#1990)', () => {
  const fail = (status: number, code: ApiErrorCode, extra: Partial<ApiError> = {}) =>
    new ApiError({
      operation: 'setStaffPin',
      code,
      status,
      message: code,
      messageEs: `server ${code}`,
      details: extra.details ?? [],
      retryAfterSeconds: extra.retryAfterSeconds ?? null,
    });

  it('a PIN taken keeps the server words and asks for another PIN', () => {
    const taken = fail(409, 'conflict', { details: [{ field: 'pin', message: 'taken' }] });
    expect(resetFailure(taken)).toEqual({ kind: 'pin', text: 'server conflict' });
  });

  it('a session over goes back to the sign-in', () => {
    expect(resetFailure(fail(401, 'unauthenticated')).kind).toBe('signedOut');
  });

  it('a person gone or changed reloads the list', () => {
    expect(resetFailure(fail(404, 'not_found')).kind).toBe('stale');
    expect(resetFailure(fail(409, 'conflict')).kind).toBe('stale');
  });

  it('a person the account may not change says so', () => {
    expect(resetFailure(fail(403, 'forbidden'))).toEqual({
      kind: 'other',
      text: 'No puedes cambiar a esta persona: su rol o alguna de sus sucursales no es tuya.',
    });
  });

  it('too many tries says how long to wait', () => {
    expect(resetFailure(fail(429, 'rate_limited', { retryAfterSeconds: 30 }))).toEqual({
      kind: 'other',
      text: 'Demasiados intentos. Intenta de nuevo en 30 segundos.',
    });
  });

  it('no answer keeps the PIN typed for the same retry', () => {
    expect(resetFailure(fail(0, 'network_error'))).toEqual({
      kind: 'offline',
      text: 'No se pudo guardar. Revisa tu conexión e intenta de nuevo.',
    });
  });
});

describe("the manager's session on the tablet (#1990)", () => {
  const real = (token: string): Account => ({ token, expiresAt: 1, refreshToken: `r-${token}` });

  it('holds the token in memory only while the flow is open', () => {
    const hold = new ManagerHold(vi.fn(() => Promise.resolve()));
    expect(hold.token()).toBeNull();
    hold.hold(real('a1'));
    expect(hold.token()).toBe('a1');
  });

  it('a save that worked revokes the session and forgets it', async () => {
    const revoke = vi.fn(() => Promise.resolve());
    const hold = new ManagerHold(revoke);
    hold.hold(real('a1'));
    await hold.end();
    expect(revoke).toHaveBeenCalledWith('a1');
    expect(hold.token()).toBeNull();
  });

  it('Cancelar (or leaving) revokes and forgets, and a sign-in that lands later is revoked too', async () => {
    const revoke = vi.fn(() => Promise.resolve());
    const hold = new ManagerHold(revoke);
    hold.hold(real('a1'));
    await hold.close();
    expect(revoke).toHaveBeenCalledWith('a1');
    expect(hold.token()).toBeNull();
    expect(hold.hold(real('late'))).toBe(false);
    expect(hold.token()).toBeNull();
    expect(revoke).toHaveBeenCalledWith('late');
  });

  it('a revoke that fails still forgets the token here', async () => {
    const revoke = vi.fn(() => Promise.reject(new Error('offline')));
    const hold = new ManagerHold(revoke);
    hold.hold(real('a1'));
    await expect(hold.end()).resolves.toBeUndefined();
    expect(hold.token()).toBeNull();
  });

  it("the token is forgotten before the revoke's answer arrives", async () => {
    let seen: string | null = 'unset';
    const hold: ManagerHold = new ManagerHold(() => {
      seen = hold.token();
      return Promise.resolve();
    });
    hold.hold(real('a1'));
    await hold.end();
    expect(seen).toBeNull();
  });

  it("the mock's demo account has nothing to revoke: it is only forgotten", async () => {
    const revoke = vi.fn(() => Promise.resolve());
    const hold = new ManagerHold(revoke);
    hold.hold({ token: 'mock-manager', expiresAt: 1 });
    await hold.end();
    expect(revoke).not.toHaveBeenCalled();
    expect(hold.token()).toBeNull();
  });

  it('a second sign-in ends the first', () => {
    const revoke = vi.fn(() => Promise.resolve());
    const hold = new ManagerHold(revoke);
    hold.hold(real('a1'));
    hold.hold(real('a2'));
    expect(revoke).toHaveBeenCalledWith('a1');
    expect(hold.token()).toBe('a2');
  });
});
