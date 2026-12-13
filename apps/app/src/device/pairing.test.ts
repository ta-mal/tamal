import { describe, expect, it } from 'vitest';
import { ApiError, type PairRequest, type PairResponse } from '@tamal/api-client';
import { lookUp, newAttempt, pair, type PairingApi, type Waits } from './pairing';

const CODE = `tamal_pair_${'a'.repeat(43)}`;

function apiError(code: ApiError['code'], status: number, retryAfterSeconds: number | null = null) {
  return new ApiError({
    operation: 'pairDevice',
    code,
    status,
    message: code,
    messageEs: code,
    retryAfterSeconds,
  });
}

const ANSWER = { device_token: 'tamal_dev_x' } as PairResponse;

function setup(answers: (PairResponse | ApiError)[]) {
  const sent: PairRequest[] = [];
  const waited: number[] = [];
  const api: PairingApi = {
    lookup: () => Promise.reject(new Error('unused')),
    pair: (request) => {
      sent.push(request);
      const next = answers.shift();
      return next instanceof ApiError || next === undefined
        ? Promise.reject(next ?? new Error('no answer'))
        : Promise.resolve(next);
    },
  };
  const waits: Waits = {
    onWait: (s) => waited.push(s),
    sleep: () => Promise.resolve(),
  };
  return { api, sent, waited, waits };
}

describe('pairing (contract 5.8)', () => {
  it('sends the code, the id, a 43-character retry secret and the platform', async () => {
    const { api, sent, waits } = setup([ANSWER]);
    const attempt = newAttempt(CODE, 'dev-1');
    const { answer } = await pair(api, attempt, '0.1.0', waits);
    expect(answer).toBe(ANSWER);
    expect(sent[0]).toEqual({
      code: CODE,
      device_id: 'dev-1',
      retry_secret: attempt.retrySecret,
      platform: 'web',
      app_version: '0.1.0',
    });
    expect(attempt.retrySecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('waits as Retry-After says on 429 and 503, then repeats the same request', async () => {
    const { api, sent, waited, waits } = setup([
      apiError('rate_limited', 429, 7),
      apiError('unavailable', 503, null),
      ANSWER,
    ]);
    await pair(api, newAttempt(CODE, 'dev-1'), '0.1.0', waits);
    expect(waited).toEqual([7, 2]);
    expect(new Set(sent.map((r) => JSON.stringify(r))).size).toBe(1);
  });

  it('makes a new device id when this one is paired elsewhere, keeping the code', async () => {
    const { api, sent, waits } = setup([apiError('device_id_taken', 409), ANSWER]);
    const { attempt } = await pair(api, newAttempt(CODE, 'dev-1'), '0.1.0', waits);
    expect(sent.map((r) => r.device_id)[0]).toBe('dev-1');
    expect(sent[1]?.device_id).not.toBe('dev-1');
    expect(sent[1]?.code).toBe(CODE);
    expect(attempt.deviceId).toBe(sent[1]?.device_id);
  });

  it('tells the caller each new attempt, so a lost answer repeats the newest one', async () => {
    const { api, sent, waits } = setup([
      apiError('device_id_taken', 409),
      apiError('unavailable', 503, null),
    ]);
    const told: string[] = [];
    // The second request gets no usable answer: the screen must hold its id and secret.
    await expect(
      pair(
        api,
        newAttempt(CODE, 'dev-1'),
        '0.1.0',
        {
          ...waits,
          sleep: () => Promise.reject(apiError('unavailable', 503, null)),
        },
        (a) => {
          told.push(`${a.deviceId}/${a.retrySecret}`);
        },
      ),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(told).toEqual([`${sent[1]?.device_id}/${sent[1]?.retry_secret}`]);
  });

  it('sends a new attempt only once the caller has kept it', async () => {
    const { api, sent, waits } = setup([apiError('device_id_taken', 409), ANSWER]);
    let kept = false;
    let sentBeforeKept = false;
    const pairing = pair(api, newAttempt(CODE, 'dev-1'), '0.1.0', waits, async () => {
      await new Promise((r) => setTimeout(r, 20));
      sentBeforeKept = sent.length > 1;
      kept = true;
    });
    await pairing;
    expect(kept).toBe(true);
    expect(sentBeforeKept).toBe(false);
  });

  it('does not wait on its own when the server asks for more than a minute', async () => {
    const { api, waited, waits } = setup([apiError('rate_limited', 429, 600), ANSWER]);
    await expect(pair(api, newAttempt(CODE, null), '0.1.0', waits)).rejects.toMatchObject({
      code: 'rate_limited',
      retryAfterSeconds: 600,
    });
    expect(waited).toEqual([]);
  });

  it('gives up with the server’s error for a used, expired or unknown code', async () => {
    for (const [code, status] of [
      ['pairing_code_used', 409],
      ['pairing_code_expired', 410],
      ['pairing_code_invalid', 404],
    ] as const) {
      const { api, waits } = setup([apiError(code, status)]);
      await expect(pair(api, newAttempt(CODE, null), '0.1.0', waits)).rejects.toMatchObject({
        code,
      });
    }
  });

  it('stops waiting after a few rounds of 429', async () => {
    const { api, waits, waited } = setup(
      Array.from({ length: 20 }, () => apiError('rate_limited', 429, 1)),
    );
    await expect(pair(api, newAttempt(CODE, null), '0.1.0', waits)).rejects.toMatchObject({
      code: 'rate_limited',
    });
    expect(waited.length).toBe(8);
  });

  it('waits on the lookup too', async () => {
    const waited: number[] = [];
    let calls = 0;
    const info = await lookUp(
      {
        lookup: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(apiError('rate_limited', 429, 3))
            : Promise.resolve({ expires_at: 'x' } as never);
        },
        pair: () => Promise.reject(new Error('unused')),
      },
      CODE,
      { onWait: (s) => waited.push(s), sleep: () => Promise.resolve() },
    );
    expect(info).toEqual({ expires_at: 'x' });
    expect(waited).toEqual([3]);
  });
});
