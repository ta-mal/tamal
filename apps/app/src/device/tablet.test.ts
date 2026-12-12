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
});
