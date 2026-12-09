import type { Me, Role } from '@tamal/api-client';
import { beforeEach, describe, expect, it } from 'vitest';
import { LOCATION, readyStore, snapshotOf } from '../local/fixtures.testing';
import type { PairingState } from '../pairing/pairing';
import { ANA, memoryPrefs, PIN_PEOPLE, typed } from '../pin/fixtures.testing';
import { createPinAuth } from '../pin/pinAuth';
import { createUnprotectedSecretStore } from '../platform/storage';
import { type AppAuth, createAppAuth } from './appAuth';
import { createDemoAuth } from './demoAuth';
import { createSession } from './session';

/**
 * The two ways in behind one `AuthProvider`: which token goes with which call, and who a
 * device opens as. The parts are the real ones; only the server and the pairing are played.
 */

const DEVICE = {
  deviceId: 'device-1',
  locationId: LOCATION.id,
  name: 'Caja 1',
  folioPrefix: 'B',
  pairedAt: '2026-12-01T10:00:00.000Z',
};

function meOf(role: Role): Me {
  return {
    user: { id: `user-${role}`, name: 'Persona de prueba' },
    tenant: { id: 'tenant-1', name: 'Restaurante de prueba' },
    role,
    permissions: role === 'waiter' ? ['pos.sell'] : ['pos.sell', 'finance.read'],
    all_locations: false,
    locations: [{ id: LOCATION.id, name: LOCATION.name }],
  };
}

async function setup(initial: PairingState) {
  const store = await readyStore(snapshotOf({ staff: PIN_PEOPLE }));
  const prefs = memoryPrefs();
  const pairing = { state: initial, started: 0 };
  const seen: (string | null)[] = [];
  const make = (): AppAuth => {
    const pairingStore = {
      getState: () => pairing.state,
      token: () => (pairing.state.status === 'paired' ? 'device-token' : null),
      start: () => {
        pairing.started += 1;
        return Promise.resolve();
      },
    };
    const auth: AppAuth = createAppAuth({
      demo: createDemoAuth({
        secrets: createUnprotectedSecretStore(prefs),
        prefs,
        // The server answers as the role in the token, like the mock: no token, the owner.
        fetchMe: async () => {
          const token = await auth.getToken('userAuth');
          seen.push(token);
          return meOf(token === null ? 'owner' : (token.replace('mock-', '') as Role));
        },
      }),
      pin: createPinAuth({ local: store.local, pairing: pairingStore, prefs, mono: () => 0 }),
      pairing: pairingStore,
    });
    return auth;
  };
  return { pairing, seen, make, auth: make() };
}

const UNPAIRED: PairingState = { status: 'unpaired', lostData: false };
const PAIRED: PairingState = { status: 'paired', device: DEVICE, revoked: false };

describe('a device that is not paired: the account (today, the demo roles)', () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    t = await setup(UNPAIRED);
  });

  it('signs in as the role that was chosen, with its token already on the call that asks', async () => {
    const user = await t.auth.signInAs('waiter');
    expect(t.seen).toEqual(['mock-waiter']);
    expect(user.role).toBe('waiter');
    expect(await t.auth.getToken('userAuth')).toBe('mock-waiter');
    expect(await t.auth.getToken('deviceAuth')).toBeNull();
  });

  it('opens again as that person after a restart', async () => {
    await t.auth.signInAs('waiter');
    const restarted = t.make();
    expect((await restarted.restore())?.role).toBe('waiter');
    expect(t.pairing.started).toBeGreaterThan(0); // it waited to know whether it is paired
    expect(await restarted.getToken('userAuth')).toBe('mock-waiter');
  });

  it('forgets the account when the person signs out', async () => {
    await t.auth.signInAs('waiter');
    await t.auth.signOut();
    expect(await t.auth.getToken('userAuth')).toBeNull();
    expect(await t.make().restore()).toBeNull();
    expect(await t.auth.refresh()).toBeNull();
  });
});

describe('a paired device: a point of sale', () => {
  let t: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    t = await setup(PAIRED);
  });

  it('always opens locked, even if an account was signed in on it before', async () => {
    t.pairing.state = UNPAIRED;
    await t.auth.signInAs('owner');
    t.pairing.state = PAIRED;
    expect(await t.make().restore()).toBeNull();
  });

  it('opens with nobody in when its protected store could not be read: it may be paired', async () => {
    t.pairing.state = UNPAIRED;
    await t.auth.signInAs('owner');
    t.pairing.state = { status: 'unavailable', what: 'credential' };
    expect(await t.make().restore()).toBeNull();
  });

  it('has its device token whoever is at the screen, and nobody too', async () => {
    expect(await t.auth.getToken('deviceAuth')).toBe('device-token');
    await t.auth.pin.signIn(ANA.id, typed('3333'));
    expect(await t.auth.getToken('deviceAuth')).toBe('device-token');
    await t.auth.signOut();
    expect(await t.auth.getToken('deviceAuth')).toBe('device-token');
  });

  it('a person who entered with a PIN has no account token', async () => {
    const result = await t.auth.pin.signIn(ANA.id, typed('3333'));
    expect(result.ok).toBe(true);
    expect(await t.auth.getToken('userAuth')).toBeNull();
    expect(await t.auth.refresh()).toMatchObject({ id: ANA.id, via: 'pin' });
  });

  it('a wrong PIN changes nothing about who is in', async () => {
    await t.auth.pin.signIn(ANA.id, typed('3333'));
    expect(await t.auth.pin.signIn(ANA.id, typed('0000'))).toMatchObject({ ok: false });
    expect(await t.auth.refresh()).toMatchObject({ id: ANA.id });
  });

  it('locking ends the session and keeps the device paired', async () => {
    const session = createSession(t.auth);
    await session.start();
    expect(session.getState()).toEqual({ status: 'signedOut' });

    const result = await t.auth.pin.signIn(ANA.id, typed('3333'));
    if (!result.ok) throw new Error('The PIN was refused.');
    session.adopt(result.user);
    expect(session.getState()).toMatchObject({ status: 'signedIn', user: { id: ANA.id } });

    await session.signOut();
    expect(session.getState()).toEqual({ status: 'signedOut' });
    expect(await t.auth.refresh()).toBeNull();
    expect(await t.auth.getToken('deviceAuth')).toBe('device-token');
    expect(t.auth.pin.lastStaffId()).toBe(ANA.id);
  });

  it('the session ends by itself when the device is un-paired', async () => {
    const session = createSession(t.auth);
    await session.start();
    const result = await t.auth.pin.signIn(ANA.id, typed('3333'));
    if (!result.ok) throw new Error('The PIN was refused.');
    session.adopt(result.user);

    t.pairing.state = { ...PAIRED, revoked: true };
    expect(await session.refresh()).toBe('ended');
    expect(session.getState()).toEqual({ status: 'signedOut' });
  });
});
