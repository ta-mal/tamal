import {
  type ApiClient,
  ApiError,
  type ApiErrorCode,
  type PushRequest,
  type PushResponse,
  type PushResult,
} from '@tamal/api-client';
import { instantOf } from '@tamal/pos-documents';
import { describe, expect, it } from 'vitest';
import { id, LOCATION, readyStore, STAFF, T0, type TestStore } from './fixtures.testing';
import { q } from './index';
import { createPusher, type Pusher, type PusherOptions } from './push';

/**
 * The push loop as a state machine, against a server the test scripts answer by answer:
 * every way a push can end, what the loop does next, and what is left on the device.
 */

const [ANA] = STAFF;
const AGUA = id(3, 3);

interface Sent {
  key: string;
  body: PushRequest;
  timeoutMs: number;
}

type Answer = PushResponse | Error | ((sent: Sent) => PushResponse | Error | Promise<PushResponse>);

function failure(code: ApiErrorCode, status: number, more: Partial<ApiError> = {}): ApiError {
  return new ApiError({
    operation: 'pushPosChanges',
    code,
    status,
    message: code,
    messageEs: code,
    details: more.details ?? [],
    retryAfterMs: more.retryAfterMs ?? null,
  });
}

const noAnswer = () => failure('network_error', 0);
const tooSlow = () => failure('timeout', 0);

/** Every document of the push, taken. */
function taken(sent: Sent, outcome: PushResult['outcome'] = 'applied'): PushResponse {
  const of = (entity: PushResult['entity'], docs: readonly { id: string }[] = []): PushResult[] =>
    docs.map((doc) => ({ entity, id: doc.id, outcome, flags: [] }));
  return {
    results: [
      ...of('shift', sent.body.shifts),
      ...of('order', sent.body.orders),
      ...of('cash_movement', sent.body.cash_movements),
    ],
    server_time: sent.body.sent_at,
  };
}

interface Rig extends TestStore {
  pusher: Pusher;
  /** What the server will answer, in order. When the list is empty it takes everything. */
  answers: Answer[];
  sent: Sent[];
  /** Opens `count` orders, a second apart. Returns their ids. */
  sell(count?: number): Promise<string[]>;
  waiting(): Promise<number>;
}

async function rig(options: Partial<PusherOptions> = {}): Promise<Rig> {
  const store = await readyStore();
  const answers: Answer[] = [];
  const sent: Sent[] = [];
  const api = {
    async call(
      name: string,
      args: { body: PushRequest; headers: Record<string, string>; timeoutMs: number },
    ) {
      expect(name).toBe('pushPosChanges');
      const request: Sent = {
        key: args.headers['Idempotency-Key'] ?? '',
        body: args.body,
        timeoutMs: args.timeoutMs,
      };
      sent.push(request);
      const next = answers.shift() ?? taken;
      const answer = typeof next === 'function' ? await next(request) : next;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as ApiClient;
  const pusher = createPusher({
    api,
    local: store.local,
    now: () => store.clock.now,
    random: () => 1,
    ...options,
  });
  const waiter = store.local.actingAs(ANA);
  return {
    ...store,
    pusher,
    answers,
    sent,
    async sell(count = 1) {
      const ids: string[] = [];
      for (let index = 0; index < count; index += 1) {
        ids.push((await waiter.openOrder({ channel: 'counter' })).id);
        store.clock.now += 1000;
      }
      return ids;
    },
    waiting: async () => (await store.local.read(q.outbox())).waiting,
  };
}

const ids = (sent: Sent): string[] => (sent.body.orders ?? []).map((order) => order.id);

describe('a push that gets through', () => {
  it('sends what waits under a key, with the time of the attempt, and takes it off the queue', async () => {
    const self = await rig();
    const [order] = await self.sell();
    expect(await self.pusher.run()).toBe('sent');

    expect(self.sent).toHaveLength(1);
    const [push] = self.sent;
    if (push === undefined) throw new Error('one push');
    expect(push.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(push.body).toMatchObject({
      device_id: (await self.local.device.identity()).deviceId,
      location_id: LOCATION.id,
      sent_at: instantOf(self.clock.now),
      shifts: [],
      cash_movements: [],
    });
    expect(ids(push)).toEqual([order]);
    expect(push.timeoutMs).toBe(20_000);
    expect(await self.waiting()).toBe(0);
    expect(self.pusher.getState()).toEqual({
      phase: 'idle',
      problem: null,
      retryAt: null,
      failures: 0,
      lastPushedAt: self.clock.now,
    });

    // Nothing waits: nothing is asked of the server.
    expect(await self.pusher.run()).toBe('empty');
    expect(self.sent).toHaveLength(1);
  });

  it('never overlaps itself: asking while it runs joins the run', async () => {
    const self = await rig();
    await self.sell(3);
    const outcomes = await Promise.all([self.pusher.run(), self.pusher.run(), self.pusher.run()]);
    expect(outcomes).toEqual(['sent', 'sent', 'sent']);
    expect(self.sent).toHaveLength(1);
  });

  it('says it is sending while it is, and tells its listeners', async () => {
    const self = await rig();
    await self.sell();
    const phases: string[] = [];
    self.pusher.subscribe(() => phases.push(self.pusher.getState().phase));
    await self.pusher.run();
    expect(phases[0]).toBe('sending');
    expect(phases.at(-1)).toBe('idle');
  });

  it('sends in several pushes what does not fit in one, oldest first', async () => {
    const self = await rig();
    const orders = await self.sell(230);
    expect(await self.pusher.run()).toBe('sent');
    expect(self.sent.map((push) => ids(push).length)).toEqual([100, 100, 30]);
    expect(self.sent.flatMap(ids)).toEqual(orders);
    expect(new Set(self.sent.map((push) => push.key)).size).toBe(3);
  });

  it('pushes again a document that was edited while its push was on its way, once', async () => {
    const self = await rig();
    const [order = ''] = await self.sell();
    self.answers.push(async (sent) => {
      // The waiter adds a line while the request is in the air.
      await self.local.actingAs(ANA).addLine(order, { menuItemId: AGUA });
      return taken(sent);
    });
    expect(await self.pusher.run()).toBe('sent');

    // The answer was about the order with no line: the one with a line went after it.
    expect(self.sent.map((push) => push.body.orders?.[0]?.lines?.length)).toEqual([0, 1]);
    expect(self.sent[1]?.key).not.toBe(self.sent[0]?.key);
    expect(await self.waiting()).toBe(0);
    // And then nothing goes a third time.
    expect(await self.pusher.run()).toBe('empty');
    expect(self.sent).toHaveLength(2);
  });
});

describe('a push with no answer', () => {
  it('goes again under the same key, with a new time, and the server sees a repeat', async () => {
    const self = await rig();
    await self.sell(2);
    // The server took it and the answer was lost on the way back.
    self.answers.push(noAnswer());
    expect(await self.pusher.run()).toBe('waiting');
    expect(await self.waiting()).toBe(2);
    expect(self.pusher.getState()).toMatchObject({ problem: 'unreachable', failures: 1 });

    self.clock.now += 60_000;
    self.answers.push((sent) => taken(sent, 'unchanged'));
    expect(await self.pusher.run()).toBe('sent');
    const [first, second] = self.sent;
    expect(second?.key).toBe(first?.key);
    expect(second?.body.orders).toEqual(first?.body.orders);
    expect(second?.body.sent_at).not.toBe(first?.body.sent_at);
    expect(await self.waiting()).toBe(0);
    expect(self.pusher.getState()).toMatchObject({ problem: null, failures: 0, retryAt: null });
  });

  it('waits longer each time, up to two minutes, and never at a round moment', async () => {
    const pausesWith = async (random: number) => {
      const self = await rig({ random: () => random });
      await self.sell();
      const pauses: number[] = [];
      for (let attempt = 0; attempt < 9; attempt += 1) {
        self.answers.push(noAnswer());
        await self.pusher.run();
        const retryAt = self.pusher.getState().retryAt ?? 0;
        pauses.push(retryAt - self.clock.now);
        self.clock.now = retryAt;
      }
      return pauses;
    };
    expect(await pausesWith(1)).toEqual([
      2000, 4000, 8000, 16_000, 32_000, 64_000, 120_000, 120_000, 120_000,
    ]);
    // The jitter: anywhere between half of that and all of it.
    expect(await pausesWith(0)).toEqual([
      1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000,
    ]);
  });

  it('does not ask the server while it waits, whoever asks', async () => {
    const self = await rig();
    await self.sell();
    self.answers.push(noAnswer());
    await self.pusher.run();
    for (let asked = 0; asked < 50; asked += 1) {
      self.clock.now += 30;
      expect(await self.pusher.run()).toBe('waiting');
    }
    expect(self.sent).toHaveLength(1);
    // Until the pause is over.
    self.clock.now += 2000;
    expect(await self.pusher.run()).toBe('sent');
  });

  it('tries at once when there is a reason to, but not a flapping network twice in two seconds', async () => {
    const self = await rig();
    await self.sell();
    self.answers.push(noAnswer(), noAnswer(), noAnswer(), noAnswer());
    await self.pusher.run(); // pause: 2 s
    self.clock.now += 100;
    self.pusher.wake('online'); // 100 ms after the last try: not a reason
    expect(await self.pusher.run()).toBe('waiting');

    self.clock.now += 2000; // 2.1 s after the last try, still inside... no: the pause is over
    self.answers.length = 0;
    self.answers.push(noAnswer(), noAnswer());
    await self.pusher.run(); // second failure: pause 4 s
    expect(self.sent).toHaveLength(2);
    self.clock.now += 2500;
    expect(await self.pusher.run()).toBe('waiting');
    // The network came back: the pause ends, the count of failures stays.
    self.pusher.wake('online');
    expect(self.pusher.getState().retryAt).toBeNull();
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.sent).toHaveLength(3);
    // It failed again: the next pause is the third one, not the first.
    expect((self.pusher.getState().retryAt ?? 0) - self.clock.now).toBe(8000);

    // A person asks: at once, however recent the last try.
    self.pusher.wake('person');
    expect(await self.pusher.run()).toBe('sent');
    expect(self.sent).toHaveLength(4);
  });

  it('halves the batch after two timeouts in a row: too much for this connection', async () => {
    const self = await rig();
    const orders = await self.sell(8);
    self.answers.push(tooSlow(), tooSlow());
    await self.pusher.run();
    self.clock.now += 5000;
    await self.pusher.run();
    self.clock.now += 10_000;
    expect(await self.pusher.run()).toBe('sent');

    expect(self.sent.map((push) => ids(push).length)).toEqual([8, 8, 4, 4]);
    // The same batch twice under one key; then smaller ones, each its own.
    const keys = self.sent.map((push) => push.key);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
    expect(self.sent.slice(2).flatMap(ids)).toEqual(orders);
    expect(await self.waiting()).toBe(0);
  });
});

describe('a server that asks to wait', () => {
  it('is obeyed: as long as it said, whatever wakes the loop', async () => {
    const self = await rig({ random: () => 0 });
    await self.sell();
    self.answers.push(failure('bad_response', 503, { retryAfterMs: 30_000 }));
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.pusher.getState()).toMatchObject({
      problem: 'busy',
      retryAt: self.clock.now + 30_000,
    });

    self.clock.now += 10_000;
    self.pusher.wake('online');
    self.pusher.wake('foreground');
    self.pusher.wake('person');
    expect(self.pusher.getState().retryAt).toBe(self.clock.now + 20_000);
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.sent).toHaveLength(1);

    self.clock.now += 20_000;
    expect(await self.pusher.run()).toBe('sent');
  });

  it('is not obeyed for ever: ten minutes at most', async () => {
    const self = await rig({ random: () => 0 });
    await self.sell();
    self.answers.push(failure('bad_response', 429, { retryAfterMs: 3_600_000 }));
    await self.pusher.run();
    expect(self.pusher.getState().retryAt).toBe(self.clock.now + 600_000);
  });

  it('treats a failing server, and whatever answers in its place, as "not now"', async () => {
    const self = await rig();
    await self.sell();
    self.answers.push(
      failure('bad_response', 502),
      failure('bad_response', 200), // the login page of a café's wifi
      failure('conflict', 409), // an answer nobody expects from a push
    );
    const problems: (string | null)[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await self.pusher.run()).toBe('waiting');
      problems.push(self.pusher.getState().problem);
      self.clock.now += 120_000;
    }
    expect(problems).toEqual(['unreachable', 'unreachable', 'failed']);
    expect(await self.waiting()).toBe(1);
    expect(await self.pusher.run()).toBe('sent');
  });
});

describe('a document the server will not take', () => {
  it('is kept and marked, and the rest of the push goes through', async () => {
    const self = await rig();
    const [good, bad = ''] = await self.sell(2);
    self.answers.push((sent) => ({
      ...taken(sent),
      results: taken(sent).results.map((result) =>
        result.id === bad
          ? { ...result, outcome: 'rejected', message: 'the document belongs to another location' }
          : result,
      ),
    }));
    expect(await self.pusher.run()).toBe('sent');
    expect(await self.local.read(q.outbox())).toMatchObject({ count: 1, refused: 1, waiting: 0 });
    expect((await self.local.read(q.outboxDetail())).refused).toMatchObject([
      { id: bad, error: 'the document belongs to another location' },
    ]);
    expect(good).not.toBe(bad);
    // Not sent again as it is, and not in the way of what is sold next.
    const [next] = await self.sell();
    expect(await self.pusher.run()).toBe('sent');
    expect(self.sent.map(ids)).toEqual([[good, bad], [next]]);
    expect(self.pusher.getState().problem).toBeNull();
  });

  it('narrows a push the server calls invalid down to the one document that is wrong', async () => {
    const self = await rig();
    const orders = await self.sell(8);
    const bad = orders[5] ?? '';
    const invalid = failure('validation_error', 422, {
      details: [{ field: 'orders.5.lines.0.name', message: 'must not be blank' }],
    });
    const server = (sent: Sent) => (ids(sent).includes(bad) ? invalid : taken(sent));
    self.answers.push(...Array.from({ length: 12 }, () => server));
    expect(await self.pusher.run()).toBe('sent');

    // 8 (no), 4 (yes), 4 (no), 2 (no), 1 (yes), 1 (no: that is the one), then the rest.
    expect(self.sent.map((push) => ids(push).length)).toEqual([8, 4, 4, 2, 1, 1, 2]);
    const detail = await self.local.read(q.outboxDetail());
    expect(detail.refused.map((each) => each.id)).toEqual([bad]);
    expect(detail.refused[0]?.error).toContain('orders.5.lines.0.name: must not be blank');
    expect(await self.waiting()).toBe(0);
    // No pause: nothing was wrong with the connection.
    expect(self.pusher.getState()).toMatchObject({ problem: null, retryAt: null, failures: 0 });
  });

  it('does the same with a push that is too large for something on the way', async () => {
    const self = await rig();
    await self.sell(2);
    const server = (sent: Sent) =>
      ids(sent).length > 1 ? failure('bad_response', 413) : taken(sent);
    self.answers.push(server, server, server);
    expect(await self.pusher.run()).toBe('sent');
    expect(self.sent.map((push) => ids(push).length)).toEqual([2, 1, 1]);
    expect(await self.local.read(q.outbox())).toMatchObject({ count: 0 });
  });

  it('starts its pauses small again after a push that got through', async () => {
    const self = await rig({ maxDocuments: 1 });
    await self.sell(2);
    self.answers.push(noAnswer(), noAnswer(), noAnswer());
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await self.pusher.run();
      self.clock.now = self.pusher.getState().retryAt ?? 0;
    }
    expect(self.pusher.getState().failures).toBe(3);
    // The first order goes through; the push of the second gets no answer.
    self.answers.push(taken, noAnswer());
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.pusher.getState()).toMatchObject({
      failures: 1,
      retryAt: self.clock.now + 2000,
    });
    expect(await self.waiting()).toBe(1);
  });

  it('counts as not confirmed a document the answer leaves out', async () => {
    const self = await rig();
    const [one, two] = await self.sell(2);
    self.answers.push((sent) => ({ ...taken(sent), results: taken(sent).results.slice(0, 1) }));
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.pusher.getState().problem).toBe('failed');
    self.clock.now += 5000;
    expect(await self.pusher.run()).toBe('sent');
    expect(self.sent.map(ids)).toEqual([[one, two], [two]]);
  });
});

describe('a server that does not know the caller', () => {
  const unknown = () => failure('unauthenticated', 401);

  it('asks the session layer once, and carries on when the session only needed refreshing', async () => {
    let asked = 0;
    const self = await rig({
      auth: {
        refresh: () => {
          asked += 1;
          return Promise.resolve({ id: 'u1' } as never);
        },
      },
    });
    await self.sell();
    self.answers.push(unknown());
    expect(await self.pusher.run()).toBe('sent');
    expect(asked).toBe(1);
    expect(self.sent).toHaveLength(2);
    expect(self.sent[1]?.key).toBe(self.sent[0]?.key);
  });

  it('stops when the session has ended, keeps everything, and does not hammer', async () => {
    let asked = 0;
    const self = await rig({
      auth: {
        refresh: () => {
          asked += 1;
          return Promise.resolve(null);
        },
      },
    });
    await self.sell(3);
    self.answers.push(unknown(), unknown());
    expect(await self.pusher.run()).toBe('stopped');
    expect(self.pusher.getState()).toMatchObject({
      problem: 'unauthenticated',
      retryAt: self.clock.now + 300_000,
    });
    expect(await self.waiting()).toBe(3);

    // The timer, a sale, the poll: none of them asks the server again.
    self.clock.now += 60_000;
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.sent).toHaveLength(1);
    // Someone signed in again: the session layer says so, and the loop tries.
    self.pusher.wake('session');
    expect(await self.pusher.run()).toBe('stopped');
    expect(asked).toBe(2);
    self.clock.now += 3000;
    self.pusher.wake('session');
    expect(await self.pusher.run()).toBe('sent');
    expect(await self.waiting()).toBe(0);
  });

  it('does not call it a session problem when the session layer cannot reach the server', async () => {
    const self = await rig({ auth: { refresh: () => Promise.reject(noAnswer()) } });
    await self.sell();
    self.answers.push(unknown());
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.pusher.getState().problem).toBe('unreachable');
  });

  it('stops when the session is refreshed and the server still refuses', async () => {
    const self = await rig({ auth: { refresh: () => Promise.resolve({ id: 'u1' } as never) } });
    await self.sell();
    self.answers.push(unknown(), unknown());
    expect(await self.pusher.run()).toBe('stopped');
    expect(self.sent).toHaveLength(2);
    expect(self.pusher.getState().problem).toBe('unauthenticated');
  });
});

describe('the other answers', () => {
  it('stops when the app is too old, with every sale still on the device', async () => {
    const self = await rig();
    await self.sell(2);
    self.answers.push(failure('upgrade_required', 426));
    expect(await self.pusher.run()).toBe('stopped');
    expect(self.pusher.getState().problem).toBe('upgradeRequired');
    expect(await self.waiting()).toBe(2);
    expect(await self.local.read(q.outbox())).toMatchObject({ refused: 0 });
  });

  it('takes a new key, once, when the server holds another push under this one', async () => {
    const self = await rig();
    await self.sell();
    self.answers.push(failure('idempotency_conflict', 409));
    expect(await self.pusher.run()).toBe('sent');
    expect(self.sent[1]?.key).not.toBe(self.sent[0]?.key);

    await self.sell();
    self.answers.push(failure('idempotency_conflict', 409), failure('idempotency_conflict', 409));
    expect(await self.pusher.run()).toBe('waiting');
    expect(self.pusher.getState().problem).toBe('failed');
  });

  it('survives its own database failing, and says so', async () => {
    const self = await rig();
    await self.sell();
    const broken = createPusher({
      api: {} as ApiClient,
      local: {
        ...self.local,
        outbox: { ...self.local.outbox, next: () => Promise.reject(new Error('disk I/O error')) },
      },
      now: () => self.clock.now,
    });
    expect(await broken.run()).toBe('waiting');
    expect(broken.getState().problem).toBe('failed');
    expect(await self.waiting()).toBe(1);
  });

  it('sends nothing from a device that holds no location yet', async () => {
    const self = await rig();
    expect(T0).toBeGreaterThan(0);
    expect(await self.pusher.run()).toBe('empty');
    expect(self.sent).toEqual([]);
  });
});
