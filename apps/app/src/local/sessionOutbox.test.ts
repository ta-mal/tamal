import { ApiError, type PinSession, type PushResponse, type PushResult } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { clearLocal } from './apply';
import { id, LOCATION_ID, order } from './fixtures.testing';
import { type PushApi, pushOutbox } from './push';
import {
  MAX_SESSIONS_IN_A_PUSH,
  nextSessionBatch,
  saveSession,
  sessionsWaiting,
  settleSessions,
} from './sessionOutbox';

const NOW = Date.parse('2026-12-15T18:00:00Z');

function session(n: number): PinSession {
  return {
    id: id(n),
    staff_id: id(900 + n),
    device_id: id(800),
    started_at: new Date(NOW - n * 1000).toISOString(),
    proof: `proof-${String(n)}`,
  };
}

async function fresh(): Promise<LocalDb> {
  const db = openTestDb();
  await migrate(db);
  return db;
}

const answer = (id_: string, outcome: PushResult['outcome'], code?: PushResult['code']) =>
  ({ entity: 'pin_session', id: id_, outcome, code, message: code ?? null }) as PushResult;

describe('PIN sessions waiting to reach the server (#168)', () => {
  it('keeps a session written when a PIN was accepted, once, and hands it out oldest first', async () => {
    const db = await fresh();
    await saveSession(db, session(2), NOW + 2);
    await saveSession(db, session(1), NOW + 1);
    await saveSession(db, session(1), NOW + 5); // a repeat changes nothing
    expect(await sessionsWaiting(db)).toBe(2);
    const batch = await nextSessionBatch(db);
    expect(batch?.sessions.map((s) => s.id)).toEqual([id(1), id(2)]);
    expect(batch?.sessions[0]).toEqual(session(1));
    expect(batch?.more).toBe(false);
  });

  it('sends no more than the contract allows in one push and says there is more', async () => {
    const db = await fresh();
    for (let n = 1; n <= MAX_SESSIONS_IN_A_PUSH + 1; n += 1)
      await saveSession(db, session(n), NOW + n);
    const batch = await nextSessionBatch(db);
    expect(batch?.sessions).toHaveLength(MAX_SESSIONS_IN_A_PUSH);
    expect(batch?.more).toBe(true);
  });

  it('forgets a confirmed session and marks every refused one', async () => {
    const db = await fresh();
    for (const n of [1, 2, 3]) await saveSession(db, session(n), NOW + n);
    const batch = await nextSessionBatch(db);
    if (batch === null) throw new Error('nothing to send');
    const report = await settleSessions(db, batch, [
      answer(id(1), 'applied'),
      answer(id(2), 'rejected', 'invalid'),
      // id(3) is not answered
    ]);
    expect(report).toEqual({ confirmed: 1, refused: 1, misplaced: 0, unanswered: 1 });
    const rows = await db.query(`SELECT id, refused FROM pin_session_pending ORDER BY id`);
    expect(rows.map((r) => r.id)).toEqual([id(2), id(3)]);
    expect(String(rows[0]?.refused)).toContain('invalid');
    expect((await nextSessionBatch(db))?.sessions.map((s) => s.id)).toEqual([id(3)]);
  });

  it("keeps a session the server called wrong_device when it is this tablet's own, and marks one of another device", async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW + 1); // device id(800), the tablet's
    await saveSession(db, { ...session(2), device_id: id(801) }, NOW + 2); // an earlier pairing's
    const batch = await nextSessionBatch(db);
    if (batch === null) throw new Error('nothing to send');
    const report = await settleSessions(
      db,
      batch,
      [answer(id(1), 'rejected', 'wrong_device'), answer(id(2), 'rejected', 'wrong_device')],
      id(800),
    );
    // The push as a whole was refused (the token is another device's): the session is good
    // once the pairing is fixed. The other pairing's session can never be accepted.
    expect(report).toEqual({ confirmed: 0, refused: 1, misplaced: 1, unanswered: 0 });
    expect((await nextSessionBatch(db))?.sessions.map((s) => s.id)).toEqual([id(1)]);
    const rows = await db.query(`SELECT refused FROM pin_session_pending WHERE id = ?`, [id(2)]);
    expect(String(rows[0]?.refused)).toContain('wrong_device');
  });

  it('keeps a wrong_device session when it does not know which device it pushes as', async () => {
    const db = await fresh();
    await saveSession(db, { ...session(2), device_id: id(801) }, NOW);
    const batch = await nextSessionBatch(db);
    if (batch === null) throw new Error('nothing to send');
    const report = await settleSessions(db, batch, [answer(id(2), 'rejected', 'wrong_device')]);
    expect(report.misplaced).toBe(1);
    expect(await sessionsWaiting(db)).toBe(1);
  });
});

describe('a push cycle carries the PIN sessions first', () => {
  it('sends the sessions before the cash and the orders, then forgets them', async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    const calls: string[] = [];
    const api: PushApi = {
      pushSessions: (_location, sessions) => {
        calls.push(`sessions:${String(sessions.length)}`);
        return Promise.resolve<PushResponse>({
          results: sessions.map((s) => answer(s.id, 'applied')),
          server_time: '2026-12-15T18:00:00Z',
        });
      },
      pushCash: () => Promise.reject(new Error('no cash here')),
      push: () => Promise.reject(new Error('no orders here')),
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(calls).toEqual(['sessions:1']);
    expect(await sessionsWaiting(db)).toBe(0);
  });

  it.each([
    // A passing failure: the sale waits for its session (a change that reaches the server
    // before it is held `identity_unverified`).
    { code: 'unavailable', status: 503, sent: 0 },
    // No answer at all (flaky wifi): the same, or the sales would be held for good.
    { code: 'network_error', status: 0, sent: 0 },
    { code: 'timeout', status: 0, sent: 0 },
    // Any other failure must not stop every sale from leaving the tablet: the orders go, the
    // cycle still ends with the error, and the session stays for the next one.
    { code: 'internal', status: 500, sent: 1 },
    // A plain-text 500 from a crashed server reads as `bad_response`: the sales still leave.
    { code: 'bad_response', status: 500, sent: 1 },
  ] as const)('a sessions push failing with $status sends $sent orders', async (failure) => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    const doc = order(1);
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, ?, NULL, ?)`,
        params: [doc.id, doc.status, JSON.stringify(doc)],
      },
      {
        sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [doc.id, NOW],
      },
    ]);
    let sent = 0;
    const api: PushApi = {
      pushSessions: () =>
        Promise.reject(
          new ApiError({
            operation: 'pushPosChanges',
            code: failure.code,
            status: failure.status,
            message: 'x',
            messageEs: 'x',
          }),
        ),
      pushCash: () => Promise.reject(new Error('no cash here')),
      push: (_location, orders) => {
        sent += orders.length;
        return Promise.resolve<PushResponse>({
          results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
          server_time: '2026-12-15T18:00:00Z',
        });
      },
    };
    await expect(pushOutbox(db, api, LOCATION_ID, () => NOW)).rejects.toMatchObject({
      status: failure.status,
    });
    expect(sent).toBe(failure.sent);
    expect(await sessionsWaiting(db)).toBe(1);
  });

  it('sends a session typed while the cycle runs before the next batch of orders', async () => {
    const db = await fresh();
    for (let n = 1; n <= 101; n += 1) {
      const doc = order(n);
      await db.batch([
        {
          sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, ?, NULL, ?)`,
          params: [doc.id, doc.status, JSON.stringify(doc)],
        },
        {
          sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
          params: [doc.id, NOW + n],
        },
      ]);
    }
    const calls: string[] = [];
    const api: PushApi = {
      pushSessions: (_location, sessions) => {
        calls.push(`sessions:${sessions.map((s) => s.id).join()}`);
        return Promise.resolve<PushResponse>({
          results: sessions.map((s) => answer(s.id, 'applied')),
          server_time: '2026-12-15T18:00:00Z',
        });
      },
      pushCash: () => Promise.reject(new Error('no cash here')),
      push: async (_location, orders) => {
        calls.push(`orders:${String(orders.length)}`);
        // Someone types their PIN while the first batch is on its way.
        if (calls.filter((c) => c.startsWith('orders')).length === 1) {
          await saveSession(db, session(7), NOW);
        }
        return {
          results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
          server_time: '2026-12-15T18:00:00Z',
        };
      },
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(calls).toEqual(['orders:100', `sessions:${id(7)}`, 'orders:1']);
  });

  it('keeps a session the server refused only for the push location, to send it after the pairing is fixed', async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    const batch = await nextSessionBatch(db);
    if (batch === null) throw new Error('nothing to send');
    const report = await settleSessions(db, batch, [answer(id(1), 'rejected', 'wrong_location')]);
    expect(report).toEqual({ confirmed: 0, refused: 0, misplaced: 1, unanswered: 0 });
    expect((await nextSessionBatch(db))?.sessions).toHaveLength(1);
  });

  it('keeps the sessions of a push the server refused as a whole (wrong_device), and sends them once the pairing is right', async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    let refusing = true;
    const api: PushApi = {
      deviceId: id(800),
      pushSessions: (_location, sessions) =>
        Promise.resolve<PushResponse>({
          results: sessions.map((s) =>
            refusing ? answer(s.id, 'rejected', 'wrong_device') : answer(s.id, 'applied'),
          ),
          server_time: '2026-12-15T18:00:00Z',
        }),
      pushCash: () => Promise.reject(new Error('no cash here')),
      push: () => Promise.reject(new Error('no orders here')),
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(await sessionsWaiting(db)).toBe(1);
    refusing = false;
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(await sessionsWaiting(db)).toBe(0);
  });

  it('asks about a session the server could not take for this place once in a cycle, not before every batch', async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    for (let n = 1; n <= 101; n += 1) {
      const doc = order(n);
      await db.batch([
        {
          sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, ?, NULL, ?)`,
          params: [doc.id, doc.status, JSON.stringify(doc)],
        },
        {
          sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
          params: [doc.id, NOW + n],
        },
      ]);
    }
    let sessionPushes = 0;
    const api: PushApi = {
      pushSessions: (_location, sessions) => {
        sessionPushes += 1;
        return Promise.resolve<PushResponse>({
          results: sessions.map((s) => answer(s.id, 'rejected', 'wrong_location')),
          server_time: '2026-12-15T18:00:00Z',
        });
      },
      pushCash: () => Promise.reject(new Error('no cash here')),
      push: (_location, orders) =>
        Promise.resolve<PushResponse>({
          results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
          server_time: '2026-12-15T18:00:00Z',
        }),
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(sessionPushes).toBe(1);
    expect(await sessionsWaiting(db)).toBe(1);
  });

  it('still sends a session typed after the server could not take the others', async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    for (let n = 1; n <= 101; n += 1) {
      const doc = order(n);
      await db.batch([
        {
          sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, ?, NULL, ?)`,
          params: [doc.id, doc.status, JSON.stringify(doc)],
        },
        {
          sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
          params: [doc.id, NOW + n],
        },
      ]);
    }
    const calls: string[] = [];
    const api: PushApi = {
      pushSessions: (_location, sessions) => {
        calls.push(`sessions:${sessions.map((s) => s.id).join()}`);
        return Promise.resolve<PushResponse>({
          results: sessions.map((s) =>
            s.id === id(1) ? answer(s.id, 'rejected', 'wrong_location') : answer(s.id, 'applied'),
          ),
          server_time: '2026-12-15T18:00:00Z',
        });
      },
      pushCash: () => Promise.reject(new Error('no cash here')),
      push: async (_location, orders) => {
        calls.push(`orders:${String(orders.length)}`);
        if (calls.filter((c) => c.startsWith('orders')).length === 1) {
          await saveSession(db, session(7), NOW + 1);
        }
        return {
          results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
          server_time: '2026-12-15T18:00:00Z',
        };
      },
    };
    await pushOutbox(db, api, LOCATION_ID, () => NOW);
    expect(calls).toEqual([
      `sessions:${id(1)}`,
      'orders:100',
      `sessions:${id(1)},${id(7)}`,
      'orders:1',
    ]);
    expect(await sessionsWaiting(db)).toBe(1);
  });

  it('keeps a waiting session when a snapshot empties the location', async () => {
    const db = await fresh();
    await saveSession(db, session(1), NOW);
    await clearLocal(db);
    expect(await sessionsWaiting(db)).toBe(1);
  });
});
