import type { PosStaff } from '@tamal/api-client';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  LOCATION,
  pullOf,
  readyStore,
  snapshotOf,
  type TestStore,
} from '../local/fixtures.testing';
import type { PairingState } from '../pairing/pairing';
import {
  ANA,
  BETO,
  handClock,
  MARISOL,
  memoryPrefs,
  type MemoryPrefs,
  PIN_PEOPLE,
  typed,
  verifierFor,
} from './fixtures.testing';
import { createPinAuth, type PinAuth } from './pinAuth';

const MINUTE = 60_000;
const DEVICE = {
  deviceId: 'device-1',
  locationId: LOCATION.id,
  name: 'Caja 1',
  folioPrefix: 'B',
  pairedAt: '2026-12-01T10:00:00.000Z',
};

interface Setup {
  store: TestStore;
  prefs: MemoryPrefs;
  mono: ReturnType<typeof handClock>;
  pairing: { state: PairingState; token: string | null };
  /** The PIN login as the app has it now. `restart()` makes a new one over the same device. */
  auth: PinAuth;
  restart(): PinAuth;
  /** The server changed the staff, and a pull brought it. */
  serverSays(staff: PosStaff[]): Promise<void>;
}

async function setup(): Promise<Setup> {
  const store = await readyStore(snapshotOf({ staff: PIN_PEOPLE }));
  const prefs = memoryPrefs();
  const mono = handClock(5_000);
  const pairing: Setup['pairing'] = {
    state: { status: 'paired', device: DEVICE, revoked: false },
    token: 'device-token',
  };
  const make = () =>
    createPinAuth({
      local: store.local,
      pairing: { getState: () => pairing.state, token: () => pairing.token },
      prefs,
      mono: mono.now,
    });
  const context: Setup = {
    store,
    prefs,
    mono,
    pairing,
    auth: make(),
    restart() {
      mono.set(0); // a new process: its forward-only clock starts again
      context.auth = make();
      return context.auth;
    },
    async serverSays(staff) {
      await store.local.incoming.pull(pullOf('11', { staff: { upserts: staff } }));
    },
  };
  return context;
}

let t: Setup;
beforeEach(async () => {
  t = await setup();
});

describe('entering with a PIN, with no network anywhere', () => {
  it('lets the right PIN in, as that person, with what their role may do', async () => {
    const result = await t.auth.signIn(ANA.id, typed('3333'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.user).toMatchObject({
      id: ANA.id,
      name: 'Ana',
      role: 'waiter',
      permissions: ['pos.sell', 'catalog.read'],
      location: { id: LOCATION.id, name: LOCATION.name },
      via: 'pin',
    });
    expect(result.failedBefore).toBe(0);
  });

  it('refuses a wrong PIN and says how many tries are left', async () => {
    expect(await t.auth.signIn(ANA.id, typed('0000'))).toEqual({
      ok: false,
      reason: 'wrong',
      attemptsLeft: 4,
      waitMs: 0,
    });
    expect(await t.auth.signIn(ANA.id, typed('3334'))).toMatchObject({ attemptsLeft: 3 });
  });

  it("refuses one person's PIN under another person's name", async () => {
    expect(await t.auth.signIn(BETO.id, typed('3333'))).toMatchObject({ reason: 'wrong' });
    expect(await t.auth.signIn(ANA.id, typed('222222'))).toMatchObject({ reason: 'wrong' });
    expect(await t.auth.signIn(BETO.id, typed('222222'))).toMatchObject({ ok: true });
  });

  it('overwrites what was typed, right or wrong or not even checked', async () => {
    const right = typed('3333');
    const wrong = typed('1234');
    const nobody = typed('3333');
    await t.auth.signIn(ANA.id, right);
    await t.auth.signIn(ANA.id, wrong);
    await t.auth.signIn('not-a-person', nobody);
    for (const pin of [right, wrong, nobody]) expect([...pin]).toEqual([0, 0, 0, 0]);
  });

  it('does not let in someone without a PIN, someone deactivated or someone unknown', async () => {
    expect(await t.auth.signIn(MARISOL.id, typed('1111'))).toEqual({
      ok: false,
      reason: 'notAllowed',
    });
    await t.serverSays([{ ...ANA, is_active: false }]);
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toEqual({ ok: false, reason: 'notAllowed' });
    expect(await t.auth.signIn('not-a-person', typed('3333'))).toMatchObject({
      reason: 'notAllowed',
    });
  });

  it('does not check a verifier it does not understand, and does not count it as a guess', async () => {
    const strange = { ...ANA, pin: { ...verifierFor('3333'), iterations: 1_000 } };
    await t.serverSays([strange]);
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(t.prefs.get('pinThrottle')).toBeNull();
  });
});

describe('the ticket: five wrong PINs lock for a minute', () => {
  async function wrong(times: number): Promise<void> {
    for (let i = 0; i < times; i += 1) {
      // Each try waits out whatever the one before it earned.
      t.mono.advance(t.auth.status(ANA).waitMs);
      await t.auth.signIn(ANA.id, typed('0000'));
    }
  }

  it('locks the person after the fifth, even for the right PIN, and opens after the minute', async () => {
    await wrong(4);
    expect(await t.auth.signIn(ANA.id, typed('0000'))).toEqual({
      ok: false,
      reason: 'wrong',
      attemptsLeft: 0,
      waitMs: MINUTE,
    });
    expect(t.auth.status(ANA).waitMs).toBe(MINUTE);
    // The right PIN is not even checked while the person waits.
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toEqual({
      ok: false,
      reason: 'waiting',
      waitMs: MINUTE,
    });
    t.mono.advance(MINUTE);
    const result = await t.auth.signIn(ANA.id, typed('3333'));
    expect(result).toMatchObject({ ok: true, failedBefore: 5 });
    expect(t.auth.status(ANA).waitMs).toBe(0);
  });

  it('keeps the lock when the app is closed and opened again', async () => {
    await wrong(5);
    const afterRestart = t.restart();
    expect(afterRestart.status(ANA).waitMs).toBe(MINUTE);
    expect(await afterRestart.signIn(ANA.id, typed('3333'))).toMatchObject({ reason: 'waiting' });
  });

  it('does not lock the others: the cashier still gets in while the waiter waits', async () => {
    await wrong(5);
    expect(await t.auth.signIn(BETO.id, typed('222222'))).toMatchObject({ ok: true });
  });

  it('a manager setting a new PIN ends the wait: the count was for the old PIN', async () => {
    await wrong(6);
    expect(t.auth.status(ANA).waitMs).toBe(2 * MINUTE);
    const renewed = { ...ANA, pin: verifierFor('8080', 'sal-nueva-de-ana') };
    await t.serverSays([renewed]);
    expect(t.auth.status(renewed).waitMs).toBe(0);
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toMatchObject({ reason: 'wrong' });
    expect(await t.auth.signIn(ANA.id, typed('8080'))).toMatchObject({ ok: true, failedBefore: 1 });
  });

  it('tells the person, when they get in, that someone tried their name', async () => {
    await wrong(3);
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toMatchObject({ ok: true, failedBefore: 3 });
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toMatchObject({ ok: true, failedBefore: 0 });
  });
});

describe('how many digits', () => {
  it('is not known until the person got in once on this device, then it is remembered', async () => {
    expect(t.auth.status(ANA).pinLength).toBeNull();
    await t.auth.signIn(ANA.id, typed('0000'));
    expect(t.auth.status(ANA).pinLength).toBeNull();
    await t.auth.signIn(ANA.id, typed('3333'));
    expect(t.auth.status(ANA).pinLength).toBe(4);
    await t.auth.signIn(BETO.id, typed('222222'));
    expect(t.restart().status(BETO).pinLength).toBe(6);
  });

  it('is forgotten when the PIN changes', async () => {
    await t.auth.signIn(ANA.id, typed('3333'));
    const renewed = { ...ANA, pin: verifierFor('808080', 'sal-nueva-de-ana') };
    expect(t.auth.status(renewed).pinLength).toBeNull();
  });
});

describe('what the device keeps about PINs', () => {
  it('never has the PIN or the verifier in its preferences', async () => {
    await t.auth.signIn(ANA.id, typed('5912'));
    await t.auth.signIn(ANA.id, typed('3333'));
    await t.auth.signIn(BETO.id, typed('918273'));
    const kept = t.prefs.dump();
    expect(kept).toContain(ANA.id); // something is kept: the counters, by person
    for (const secret of ['3333', '5912', '918273', ANA.pin?.hash_b64, ANA.pin?.salt_b64]) {
      expect(kept).not.toContain(secret);
    }
  });
});

describe('the session of someone who entered with a PIN', () => {
  it('is never restored: a device that restarts is locked', async () => {
    await t.auth.signIn(ANA.id, typed('3333'));
    expect(await t.auth.restore()).toBeNull();
    expect(await t.restart().restore()).toBeNull();
    expect(await t.auth.refresh()).toBeNull();
  });

  it('sends the device token for the POS and no person token at all', async () => {
    await t.auth.signIn(ANA.id, typed('3333'));
    expect(await t.auth.getToken('deviceAuth')).toBe('device-token');
    expect(await t.auth.getToken('userAuth')).toBeNull();
  });

  it('follows the server at the next sync: a new role takes effect', async () => {
    await t.auth.signIn(ANA.id, typed('3333'));
    await t.serverSays([{ ...ANA, role: 'cashier', permissions: ['pos.sell', 'pos.pay'] }]);
    expect(await t.auth.refresh()).toMatchObject({
      id: ANA.id,
      role: 'cashier',
      permissions: ['pos.sell', 'pos.pay'],
    });
  });

  it('ends when the person is deactivated, loses their PIN or gets a new one', async () => {
    for (const change of [
      { ...ANA, is_active: false },
      { ...ANA, pin: null },
      { ...ANA, pin: verifierFor('8080', 'sal-nueva-de-ana') },
    ]) {
      const fresh = await setup();
      await fresh.auth.signIn(ANA.id, typed('3333'));
      await fresh.serverSays([change]);
      expect(await fresh.auth.refresh(), JSON.stringify(change)).toBeNull();
      // And it stays ended.
      expect(await fresh.auth.refresh()).toBeNull();
    }
  });

  it('ends when the device is un-paired, and nobody gets in after', async () => {
    await t.auth.signIn(ANA.id, typed('3333'));
    t.pairing.state = { status: 'paired', device: DEVICE, revoked: true };
    expect(await t.auth.refresh()).toBeNull();
    expect(await t.auth.signIn(ANA.id, typed('3333'))).toEqual({
      ok: false,
      reason: 'deviceNotReady',
    });
    // A device that is not ready is nobody's wrong guess.
    expect(t.prefs.get('pinThrottle')).toBeNull();
  });

  it('remembers who was there before a lock, to send them back where they were', async () => {
    expect(t.auth.lastStaffId()).toBeNull();
    await t.auth.signIn(ANA.id, typed('3333'));
    await t.auth.signOut();
    expect(t.auth.lastStaffId()).toBe(ANA.id);
    await t.auth.signIn(BETO.id, typed('222222'));
    expect(t.auth.lastStaffId()).toBe(ANA.id);
    await t.auth.signOut();
    expect(t.auth.lastStaffId()).toBe(BETO.id);
  });
});

describe('a PIN without a session: a manager authorising something (#168)', () => {
  it('checks and counts the same way, and leaves the session as it was', async () => {
    await t.auth.signIn(ANA.id, typed('3333'));
    const check = await t.auth.check(BETO.id, typed('222222'));
    expect(check).toMatchObject({ ok: true, staff: { id: BETO.id, role: 'cashier' } });
    expect(await t.auth.check(BETO.id, typed('000000'))).toMatchObject({ reason: 'wrong' });
    // Ana is still the one signed in.
    expect(await t.auth.refresh()).toMatchObject({ id: ANA.id });
  });
});
