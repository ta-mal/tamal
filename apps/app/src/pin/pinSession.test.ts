import { describe, expect, it } from 'vitest';
import { ApiError, type PinSession, type StaffSession } from '@tamal/api-client';
import { newPinSession, PinAgain, StaffTokens } from './pinSession';

const T0 = Date.parse('2026-12-12T10:00:00Z');
const SESSION: PinSession = {
  id: 's1',
  staff_id: 'p1',
  device_id: 'd1',
  started_at: new Date(T0).toISOString(),
  proof: 'x',
};

function staff(token: string, expiresAt: number): StaffSession {
  return {
    token,
    expires_at: new Date(expiresAt).toISOString(),
    permissions: [],
    session_id: 's1',
    staff_id: 'p1',
  };
}

const expired = new ApiError({
  operation: 'startPinSession',
  code: 'session_expired',
  status: 401,
  message: 'expired',
  messageEs: 'Escribe tu PIN de nuevo.',
});

describe('a PIN session', () => {
  it('is written with a UUIDv7, the instant and a 44-character proof', async () => {
    const keys = { proofKey: new Uint8Array(32).fill(7) };
    const s = await newPinSession(keys, 'p1', 'd1', T0 + 0.9);
    expect(s.started_at).toBe('2026-12-12T10:00:00.000Z');
    expect(s.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(s.proof).toHaveLength(44);
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});

describe('the back-office token of a PIN session', () => {
  it('is asked once and kept until it is about to run out', async () => {
    let now = T0;
    let asked = 0;
    const tokens = new StaffTokens(
      () => {
        asked += 1;
        return Promise.resolve(staff(`t${asked}`, now + 600_000));
      },
      SESSION,
      () => now,
    );
    expect(await tokens.token()).toBe('t1');
    now += 300_000;
    expect(await tokens.token()).toBe('t1');
    now += 290_000;
    expect(await tokens.token()).toBe('t2');
    tokens.forget();
    expect(await tokens.token()).toBe('t3');
  });

  it('asks for the PIN again when the server says the session is over', async () => {
    const tokens = new StaffTokens(
      () => Promise.reject(expired),
      SESSION,
      () => T0,
    );
    await expect(tokens.token()).rejects.toEqual(new PinAgain('Escribe tu PIN de nuevo.'));
    await expect(tokens.token()).rejects.toMatchObject({ messageEs: 'Escribe tu PIN de nuevo.' });
  });

  it('asks for the PIN again after 12 hours without asking the server', async () => {
    let asked = 0;
    const tokens = new StaffTokens(
      () => {
        asked += 1;
        return Promise.resolve(staff('t', T0 + 1e9));
      },
      SESSION,
      () => T0 + 12 * 3600_000,
    );
    await expect(tokens.token()).rejects.toBeInstanceOf(PinAgain);
    expect(asked).toBe(0);
  });

  it('passes on any other error, such as no network', async () => {
    const offline = new ApiError({
      operation: 'startPinSession',
      code: 'network_error',
      status: 0,
      message: 'x',
      messageEs: 'x',
    });
    const tokens = new StaffTokens(
      () => Promise.reject(offline),
      SESSION,
      () => T0,
    );
    await expect(tokens.token()).rejects.toBe(offline);
  });
});
