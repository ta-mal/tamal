import { ApiError, type Me, type Role, ROLE_PERMISSIONS } from '@tamal/api-client';
import { describe, expect, it, vi } from 'vitest';
import { createUnprotectedSecretStore } from '../platform/storage';
import type { KeyValueStore } from '../platform/types';
import { createDemoAuth } from './demoAuth';
import { createSession } from './session';
import { type AuthProvider, type SessionUser, userFromMe } from './types';

function meOf(role: Role, name = 'Persona de prueba'): Me {
  return {
    user: { id: `user-${role}`, name },
    tenant: { id: 'tenant-1', name: 'Restaurante de prueba' },
    role,
    permissions: [...ROLE_PERMISSIONS[role]],
    all_locations: false,
    locations: [{ id: 'location-1', name: 'Centro' }],
  };
}

function memoryStore(): KeyValueStore {
  const values = new Map<string, string>();
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
    remove: (key) => void values.delete(key),
  };
}

function unreachable(): ApiError {
  return new ApiError({
    operation: 'getMe',
    code: 'network_error',
    status: 0,
    message: 'The server could not be reached.',
    messageEs: 'No hay conexión con el servidor.',
  });
}

function unauthenticated(): ApiError {
  return new ApiError({
    operation: 'getMe',
    code: 'unauthenticated',
    status: 401,
    message: 'The session has ended.',
    messageEs: 'Tu sesión terminó.',
  });
}

/** A provider whose answers a test sets. */
function fakeAuth(saved: SessionUser | null) {
  const answers = { restore: saved, refresh: saved as SessionUser | null | Error };
  const signOut = vi.fn(() => Promise.resolve());
  const auth: AuthProvider = {
    restore: () => Promise.resolve(answers.restore),
    refresh: () =>
      answers.refresh instanceof Error
        ? Promise.reject(answers.refresh)
        : Promise.resolve(answers.refresh),
    getToken: () => null,
    signOut,
  };
  return { auth, answers, signOut };
}

describe('the session', () => {
  const waiter = userFromMe(meOf('waiter'));

  it('starts by reading what the device remembers', async () => {
    const session = createSession(fakeAuth(waiter).auth);
    expect(session.getState()).toEqual({ status: 'restoring' });
    await session.start();
    expect(session.getState()).toEqual({ status: 'signedIn', user: waiter });
  });

  it('is signed out when the device remembers nobody', async () => {
    const session = createSession(fakeAuth(null).auth);
    await session.start();
    expect(session.getState()).toEqual({ status: 'signedOut' });
  });

  it('is signed out, not stuck, when reading the device fails', async () => {
    const { auth } = fakeAuth(null);
    auth.restore = () => Promise.reject(new Error('storage is broken'));
    const session = createSession(auth);
    await session.start();
    expect(session.getState()).toEqual({ status: 'signedOut' });
  });

  it('tells its listeners, and stops when they leave', async () => {
    const session = createSession(fakeAuth(null).auth);
    const listener = vi.fn();
    const leave = session.subscribe(listener);
    await session.start();
    expect(listener).toHaveBeenCalledTimes(1);
    leave();
    session.adopt(waiter);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps someone who signed in while the device was still being read', async () => {
    const session = createSession(fakeAuth(null).auth);
    const started = session.start();
    session.adopt(waiter);
    await started;
    expect(session.getState()).toEqual({ status: 'signedIn', user: waiter });
  });

  it('takes the new permissions when the server says the role changed', async () => {
    const { auth, answers } = fakeAuth(waiter);
    const session = createSession(auth);
    await session.start();
    const promoted = { ...userFromMe(meOf('cashier')), id: waiter.id };
    answers.refresh = promoted;
    expect(await session.refresh()).toBe('kept');
    expect(session.getState()).toEqual({ status: 'signedIn', user: promoted });
  });

  it('keeps the person in when the server cannot be reached: offline is not signed out', async () => {
    const { auth, answers } = fakeAuth(waiter);
    const session = createSession(auth);
    await session.start();
    answers.refresh = unreachable();
    expect(await session.refresh()).toBe('kept');
    expect(session.getState()).toEqual({ status: 'signedIn', user: waiter });
  });

  it('signs the person out when the server says the session ended', async () => {
    const { auth, answers } = fakeAuth(waiter);
    const session = createSession(auth);
    await session.start();
    answers.refresh = null;
    expect(await session.refresh()).toBe('ended');
    expect(session.getState()).toEqual({ status: 'signedOut' });
  });

  it('forgets the session on the device when signing out', async () => {
    const { auth, signOut } = fakeAuth(waiter);
    const session = createSession(auth);
    await session.start();
    await session.signOut();
    expect(session.getState()).toEqual({ status: 'signedOut' });
    expect(signOut).toHaveBeenCalledOnce();
  });
});

describe('the demo sign-in', () => {
  function setup() {
    const prefs = memoryStore();
    const secrets = createUnprotectedSecretStore(memoryStore());
    const server = { answer: (role: Role): Me | Error => meOf(role) };
    const make = () => {
      const auth = createDemoAuth({
        secrets,
        prefs,
        fetchMe: () => {
          // The mock API reads the role from the token, as the real call would send it.
          const token = auth.getToken('userAuth') as string | null;
          const role = token?.replace('mock-', '') as Role;
          const answer = server.answer(role);
          return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
        },
      });
      return auth;
    };
    return { make, server };
  }

  it('sends the mock token of the chosen role, and no token before', async () => {
    const auth = setup().make();
    expect(auth.getToken('userAuth')).toBeNull();
    const user = await auth.signInAs('kitchen');
    expect(auth.getToken('userAuth')).toBe('mock-kitchen');
    expect(user.role).toBe('kitchen');
    expect(user.permissions).toEqual(ROLE_PERMISSIONS.kitchen);
    expect(user.location).toEqual({ id: 'location-1', name: 'Centro' });
  });

  it('has no device token: pairing is #141', async () => {
    const auth = setup().make();
    await auth.signInAs('owner');
    expect(auth.getToken('deviceAuth')).toBeNull();
  });

  it('stays signed out when the server does not answer', async () => {
    const { make, server } = setup();
    const auth = make();
    server.answer = unreachable;
    await expect(auth.signInAs('owner')).rejects.toThrow(ApiError);
    expect(auth.getToken('userAuth')).toBeNull();
    expect(await make().restore()).toBeNull();
  });

  it('opens again after a restart with no network, from what the device kept', async () => {
    const { make, server } = setup();
    await make().signInAs('cashier');
    server.answer = unreachable;
    const afterRestart = make();
    const user = await afterRestart.restore();
    expect(user?.role).toBe('cashier');
    expect(user?.permissions).toEqual(ROLE_PERMISSIONS.cashier);
    expect(afterRestart.getToken('userAuth')).toBe('mock-cashier');
  });

  it('keeps the person in when a refresh cannot reach the server', async () => {
    const { make, server } = setup();
    const auth = make();
    await auth.signInAs('waiter');
    server.answer = unreachable;
    await expect(auth.refresh()).rejects.toThrow(ApiError);
    expect(auth.getToken('userAuth')).toBe('mock-waiter');
  });

  it('forgets everything when the server says the session ended', async () => {
    const { make, server } = setup();
    const auth = make();
    await auth.signInAs('waiter');
    server.answer = unauthenticated;
    expect(await auth.refresh()).toBeNull();
    expect(auth.getToken('userAuth')).toBeNull();
    expect(await make().restore()).toBeNull();
  });

  it('forgets everything on sign out', async () => {
    const { make } = setup();
    const auth = make();
    await auth.signInAs('manager');
    await auth.signOut();
    expect(auth.getToken('userAuth')).toBeNull();
    expect(await make().restore()).toBeNull();
  });

  it('a demo build enters as its role by itself, but only when the device remembers nobody', async () => {
    const prefs = memoryStore();
    const secrets = createUnprotectedSecretStore(memoryStore());
    const fetchMe = vi.fn(() => Promise.resolve(meOf('kitchen')));
    const first = createDemoAuth({ secrets, prefs, fetchMe, startAs: 'kitchen' });
    expect((await first.restore())?.role).toBe('kitchen');
    expect(first.getToken('userAuth')).toBe('mock-kitchen');

    // Someone chose another role since: the build's default does not override them.
    await first.signInAs('kitchen');
    await secrets.set('demoRole', 'waiter');
    prefs.set('demoMe', JSON.stringify(meOf('waiter')));
    const second = createDemoAuth({ secrets, prefs, fetchMe, startAs: 'kitchen' });
    expect((await second.restore())?.role).toBe('waiter');

    // Not a role of the contract: ignored.
    const third = createDemoAuth({
      secrets: createUnprotectedSecretStore(memoryStore()),
      prefs: memoryStore(),
      fetchMe,
      startAs: 'chef',
    });
    expect(await third.restore()).toBeNull();
  });

  it('does not trust a saved answer that is damaged or belongs to another role', async () => {
    const prefs = memoryStore();
    const secrets = createUnprotectedSecretStore(memoryStore());
    await secrets.set('demoRole', 'waiter');
    prefs.set('demoMe', '{"role":"owner"');
    const fetchMe = vi.fn(() => Promise.resolve(meOf('waiter')));
    const user = await createDemoAuth({ secrets, prefs, fetchMe }).restore();
    expect(fetchMe).toHaveBeenCalledOnce();
    expect(user?.role).toBe('waiter');

    prefs.set('demoMe', JSON.stringify(meOf('owner')));
    const again = await createDemoAuth({ secrets, prefs, fetchMe }).restore();
    expect(fetchMe).toHaveBeenCalledTimes(2);
    expect(again?.permissions).toEqual(ROLE_PERMISSIONS.waiter);
  });
});
