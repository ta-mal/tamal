import type { ApiClient, DollarRate, PinSession } from '@tamal/api-client';
import { ApiError } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { applyDollarRate, dollarRateCall, readDollarSettings, saveOutcome } from './dollarRate';
import { LOCATION_ID, snapshotOf } from './fixtures.testing';

/**
 * TM-2105 (proposed, design 08 section 6.2): Caja's "Tipo de cambio del dólar". A manager's own
 * Caja saves with her PIN session; anyone else's with a manager's PIN, as a PIN session of that
 * manager (`POST /v1/pos/sessions`, then her token). Offline nothing is saved. The answer is
 * applied to the tablet's settings at once (a pull brings the same later).
 */
const ANSWER: DollarRate = {
  location_id: LOCATION_ID,
  business_date: '2026-12-13',
  rate: '17.25',
  set_at: '2026-12-13T18:00:00Z',
  set_by: 'm',
} as DollarRate;

interface Seen {
  name: string;
  args: unknown;
}

function fakeApi(seen: Seen[], tag: string, answer: (name: string) => unknown): ApiClient {
  return {
    call: (name: string, args: unknown) => {
      seen.push({ name: `${tag}:${name}`, args });
      const value = answer(name);
      return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
    },
  } as unknown as ApiClient;
}

describe('setting the rate', () => {
  it('a manager’s own Caja saves with her own session', async () => {
    const seen: Seen[] = [];
    const call = dollarRateCall(
      fakeApi(seen, 'device', () => null),
      fakeApi(seen, 'own', () => ANSWER),
      LOCATION_ID,
      () => fakeApi(seen, 'manager', () => ANSWER),
    );
    expect(await call('17.25')).toEqual(ANSWER);
    expect(seen).toEqual([
      { name: 'own:setDollarRate', args: { path: { id: LOCATION_ID }, body: { rate: '17.25' } } },
    ]);
  });

  it('anyone else’s saves as the manager who typed her PIN: her session, then her token', async () => {
    const seen: Seen[] = [];
    const tokens: string[] = [];
    const session = { id: 's', staff_id: 'm' } as PinSession;
    const call = dollarRateCall(
      fakeApi(seen, 'device', () => ({ token: 'manager-token', expires_at: '' })),
      fakeApi(seen, 'own', () => ANSWER),
      LOCATION_ID,
      (token) => {
        tokens.push(token);
        return fakeApi(seen, 'manager', () => ANSWER);
      },
    );
    expect(await call(null, session)).toEqual(ANSWER);
    expect(seen.map((s) => s.name)).toEqual(['device:startPinSession', 'manager:setDollarRate']);
    expect(seen[0]?.args).toEqual({ body: session });
    expect(seen[1]?.args).toEqual({ path: { id: LOCATION_ID }, body: { rate: null } });
    expect(tokens).toEqual(['manager-token']);
  });
});

describe('what Caja says after a save', () => {
  it('offline, refused or failed: nothing was saved', () => {
    const error = (status: number, code: string) =>
      new ApiError({
        operation: 'setDollarRate',
        code: code as ApiError['code'],
        status,
        message: 'x',
        messageEs: 'x',
      });
    expect(saveOutcome(error(0, 'network_error'))).toBe('offline');
    expect(saveOutcome(error(0, 'timeout'))).toBe('offline');
    expect(saveOutcome(error(403, 'permission_missing'))).toBe('refused');
    expect(saveOutcome(error(500, 'internal'))).toBe('failed');
    expect(saveOutcome(new Error('boom'))).toBe('failed');
  });
});

describe('the tablet’s settings', () => {
  it('show the rate the server answered, and keep the other settings', async () => {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(db, snapshotOf());
    expect((await readDollarSettings(db))?.dollar_rate ?? null).toBeNull();
    const before = await readDollarSettings(db);
    await applyDollarRate(db, ANSWER);
    const after = await readDollarSettings(db);
    expect(after?.dollar_rate).toEqual(ANSWER);
    expect({ ...after, dollar_rate: undefined }).toEqual({ ...before, dollar_rate: undefined });
  });
});
