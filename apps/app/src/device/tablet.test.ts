import { describe, expect, it } from 'vitest';
import type { PairResponse } from '@tamal/api-client';
import { MemoryKeyValue } from './store';
import { Tablet } from './tablet';

const ANSWER = {
  device: { id: 'dev-1', name: 'Caja 1', folio_prefix: 'A' },
  tenant: { id: 't1', name: 'Taquería El Güero' },
  location: { id: 'l1', name: 'Centro' },
  device_token: 'tamal_dev_secret-token',
  verifier_key_b64: 'a2V5',
} as PairResponse;

/** A store whose reads and writes take a moment, so two callers can interleave. */
class SlowKeyValue extends MemoryKeyValue {
  failWrites = 0;
  override async get(key: string): Promise<unknown> {
    await new Promise((r) => setTimeout(r, 5));
    return super.get(key);
  }
  override async set(key: string, value: unknown): Promise<void> {
    await new Promise((r) => setTimeout(r, 5));
    if (this.failWrites > 0) {
      this.failWrites -= 1;
      throw new Error('storage busy');
    }
    return super.set(key, value);
  }
}

const CLOCK = { wall: 1_000_000, mono: 5_000, origin: 1 };

describe('counting wrong PINs on the tablet', () => {
  it('counts wrong PINs typed at the same moment in two tabs together', async () => {
    const kv = new SlowKeyValue();
    const a = new Tablet(kv);
    const b = new Tablet(kv);
    await Promise.all([a.startTry('p1', CLOCK), b.startTry('p1', CLOCK)]);
    expect((await a.tries('p1')).wrong).toBe(2);
  });

  it('lets only five PINs be tested when eight tabs type at the same moment', async () => {
    const kv = new SlowKeyValue();
    const tabs = Array.from({ length: 8 }, () => new Tablet(kv));
    const answers = await Promise.all(tabs.map((t) => t.startTry('p1', CLOCK)));
    expect(answers.filter((a) => !a.blocked)).toHaveLength(5);
  });

  it('starts the count again after a right PIN', async () => {
    const tablet = new Tablet(new SlowKeyValue());
    for (let i = 0; i < 3; i += 1) await tablet.startTry('p1', CLOCK);
    await tablet.clearTries('p1');
    expect((await tablet.startTry('p1', CLOCK)).tries.wrong).toBe(1);
  });

  it('lets a wait run out once when the date was moved back after it was saved', async () => {
    const kv = new SlowKeyValue();
    const saver = new Tablet(kv);
    for (let i = 0; i < 5; i += 1) await saver.startTry('p1', CLOCK); // a wait of a minute
    // Another page load, whose date is a day earlier: the whole wait counts again from here...
    const back = { wall: CLOCK.wall - 86_400_000, mono: 100, origin: 2 };
    const reload = new Tablet(kv);
    expect((await reload.startTry('p1', back)).blocked).toBe(true);
    // ...and then runs out, instead of being counted from the start at every try.
    const minuteLater = { ...back, wall: back.wall + 61_000, mono: back.mono + 61_000 };
    expect((await new Tablet(kv).startTry('p1', minuteLater)).blocked).toBe(false);
  });

  it('tries the save again when the store fails once', async () => {
    const kv = new SlowKeyValue();
    const tablet = new Tablet(kv);
    kv.failWrites = 1;
    const { tries } = await tablet.startTry('p1', CLOCK);
    expect(tries.wrong).toBe(1);
    expect((await new Tablet(kv).tries('p1')).wrong).toBe(1);
  });

  it('keeps the count in memory when the store keeps failing', async () => {
    const kv = new SlowKeyValue();
    const tablet = new Tablet(kv);
    kv.failWrites = 99;
    const first = await tablet.startTry('p1', CLOCK);
    expect(first.saved).toBe(false);
    const second = await tablet.startTry('p1', CLOCK);
    expect(second.tries.wrong).toBe(2);
  });
});

describe('the tablet’s storage', () => {
  it('keeps the token and the verifier key sealed, never as plain text', async () => {
    const kv = new MemoryKeyValue();
    const tablet = new Tablet(kv);
    await tablet.savePairing(ANSWER);

    const stored = JSON.stringify([...kv.map.entries()], (_k, v: unknown) =>
      v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)) : v,
    );
    expect(stored).not.toContain('secret-token');
    expect(stored).not.toContain('a2V5');
    expect(kv.map.get('vault-key')).toBeInstanceOf(CryptoKey);
    expect((kv.map.get('vault-key') as CryptoKey).extractable).toBe(false);

    const loaded = await tablet.load();
    expect(loaded?.secrets).toEqual({ token: 'tamal_dev_secret-token', verifierKeyB64: 'a2V5' });
    expect(loaded?.paired).toMatchObject({ deviceId: 'dev-1', name: 'Caja 1', folioPrefix: 'A' });
  });

  it('keeps a pairing attempt sealed until an answer arrives, for that code only', async () => {
    const kv = new MemoryKeyValue();
    const tablet = new Tablet(kv);
    const attempt = { code: 'tamal_pair_one', deviceId: 'dev-9', retrySecret: 'shh-secret' };
    await tablet.saveAttempt(attempt);
    expect(JSON.stringify([...kv.map.keys()])).not.toContain('shh');
    expect(await tablet.attemptFor('tamal_pair_one')).toEqual(attempt);
    expect(await tablet.attemptFor('tamal_pair_two')).toBeNull();
    await tablet.savePairing(ANSWER);
    expect(await tablet.attemptFor('tamal_pair_one')).toBeNull();
  });

  it('opens nothing once its key is gone', async () => {
    const kv = new MemoryKeyValue();
    const tablet = new Tablet(kv);
    await tablet.savePairing(ANSWER);
    kv.map.delete('vault-key');
    expect(await tablet.load()).toBeNull();
  });

  it('forgets the pairing when un-paired but keeps its device id', async () => {
    const kv = new MemoryKeyValue();
    const tablet = new Tablet(kv);
    await tablet.savePairing(ANSWER);
    await tablet.saveStaff([], '2026-12-12T00:00:00Z');
    await tablet.forget('revoked');
    expect(await tablet.load()).toBeNull();
    expect(await tablet.loadStaff()).toBeNull();
    expect(await tablet.unpairedReason()).toBe('revoked');
    expect(await tablet.lastDeviceId()).toBe('dev-1');
    await tablet.savePairing(ANSWER);
    expect(await tablet.unpairedReason()).toBeNull();
  });

  it('never leaves a start between the pairing going and the reason being saved', async () => {
    // A page reloaded while another page of the same tablet is forgetting (each write is its own
    // step in the browser) must start on the "a manager un-paired it" screen, not on the
    // welcome: after every single write, a tablet that no longer loads already holds its reason.
    const bad: string[] = [];
    const kv = new MemoryKeyValue();
    const tablet = new Tablet(kv);
    await tablet.savePairing(ANSWER);
    const check = (after: string) => {
      const loads = kv.map.has('paired') && kv.map.has('sealed:secrets');
      if (!loads && kv.map.get('unpaired') === undefined) bad.push(after);
    };
    const set = kv.set.bind(kv);
    const del = kv.delete.bind(kv);
    kv.set = async (k, v) => {
      await set(k, v);
      check(`set ${k}`);
    };
    kv.delete = async (k) => {
      await del(k);
      check(`delete ${k}`);
    };
    await tablet.forget('revoked');
    expect(bad).toEqual([]);
  });
});
