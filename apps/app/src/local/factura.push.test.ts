import { ApiError, type FacturaRequestAck, type FacturaRequestIn } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb, type TestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import { applySnapshot, clearLocal } from './apply';
import { askFactura, type FacturaCall, facturaAsked, pushFacturas } from './factura';
import { id, LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { type PushApi, pushOutbox } from './push';

const ORDER = id(500);
const CHECK = id(501);
const WAITER = id(502);
const T = Date.parse('2026-12-28T20:00:00Z');
const RFC = 'EKU9003173C9';
const EMAIL = 'guest@taqueria.example';

async function fresh(): Promise<TestDb> {
  const db = openTestDb();
  await migrate(db);
  return db;
}

const ask = (db: LocalDb, extra: { checkId?: string | null } = {}) =>
  askFactura(db, {
    orderId: ORDER,
    checkId: extra.checkId === undefined ? CHECK : extra.checkId,
    rfc: ' eku9003173c9 ',
    email: EMAIL,
    name: 'Taqueria Example',
    postalCode: '44100',
    taxRegime: '601',
    requestedBy: WAITER,
    nowMs: T,
  });

const ack = (_body: FacturaRequestIn, sent: string): FacturaRequestAck => ({
  id: sent,
  outcome: 'applied',
  flags: [],
});

function failure(status: number, code: ApiError['code'] = 'internal'): ApiError {
  return new ApiError({
    operation: 'putFacturaRequest',
    code,
    status,
    message: code,
    messageEs: 'Error.',
  });
}

async function rows(db: LocalDb) {
  return db.query(`SELECT id, doc, sent_at FROM factura_request`);
}

describe('asking for a factura and sending it', () => {
  it('writes the request in one statement with a device-made id, and the tablet knows it asked', async () => {
    const db = await fresh();
    const before = db.statements.writes;
    const made = await ask(db);
    expect(db.statements.writes - before).toBe(1);
    expect(made).toMatch(/^[0-9a-f-]{36}$/);
    expect(await facturaAsked(db, ORDER, CHECK)).toBe(true);
    expect(await facturaAsked(db, ORDER, id(999))).toBe(false);
    expect(await facturaAsked(db, id(998), CHECK)).toBe(false);
    expect(await facturaAsked(db, ORDER, null)).toBe(false);
  });

  it('refuses an RFC or email that does not pass, without carrying them in the error', async () => {
    const db = await fresh();
    const error = await askFactura(db, {
      orderId: ORDER,
      checkId: null,
      rfc: 'BAD1',
      email: EMAIL,
      requestedBy: WAITER,
    }).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('BAD1');
    expect((error as Error).message).not.toContain(EMAIL);
  });

  it('PUTs the data under the device-made id, a 200 wipes the doc and keeps "asked"', async () => {
    const db = await fresh();
    const made = await ask(db);
    const calls: { sent: string; body: FacturaRequestIn }[] = [];
    const put: FacturaCall = (sent, body) => {
      calls.push({ sent, body });
      return Promise.resolve(ack(body, sent));
    };
    await pushFacturas(db, put, () => T + 1000);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sent).toBe(made);
    expect(calls[0]?.body).toEqual({
      order_id: ORDER,
      check_id: CHECK,
      rfc: RFC,
      email: EMAIL,
      name: 'Taqueria Example',
      postal_code: '44100',
      tax_regime: '601',
      requested_at: '2026-12-28T20:00:00.000Z',
      requested_by: WAITER,
    });
    const [row] = await rows(db);
    expect(row?.doc).toBeNull();
    expect(Number(row?.sent_at)).toBe(T + 1000);
    expect(JSON.stringify(await rows(db))).not.toContain(RFC);
    expect(await facturaAsked(db, ORDER, CHECK)).toBe(true);
  });

  it('a 404 (the route is not deployed yet) keeps the request waiting, data included', async () => {
    const db = await fresh();
    await ask(db);
    await expect(
      pushFacturas(db, () => Promise.reject(failure(404, 'not_found'))),
    ).rejects.toBeInstanceOf(ApiError);
    const [row] = await rows(db);
    expect(row?.doc).not.toBeNull();
    expect(row?.sent_at).toBeNull();
  });

  it('a second push after a 200 sends nothing', async () => {
    const db = await fresh();
    await ask(db);
    let n = 0;
    const put: FacturaCall = (sent, body) => {
      n += 1;
      return Promise.resolve(ack(body, sent));
    };
    await pushFacturas(db, put);
    await pushFacturas(db, put);
    expect(n).toBe(1);
  });

  it('sends oldest first', async () => {
    const db = await fresh();
    const second = await askFactura(db, {
      orderId: id(510),
      checkId: null,
      rfc: RFC,
      email: EMAIL,
      requestedBy: WAITER,
      nowMs: T + 5000,
    });
    const first = await askFactura(db, {
      orderId: id(511),
      checkId: null,
      rfc: RFC,
      email: EMAIL,
      requestedBy: WAITER,
      nowMs: T,
    });
    const seen: string[] = [];
    await pushFacturas(db, (sent, body) => {
      seen.push(sent);
      return Promise.resolve(ack(body, sent));
    });
    expect(seen).toEqual([first, second]);
  });

  it('a network failure keeps the doc and throws, so it waits', async () => {
    const db = await fresh();
    await ask(db);
    const put: FacturaCall = () => Promise.reject(failure(503, 'unavailable'));
    await expect(pushFacturas(db, put)).rejects.toBeInstanceOf(ApiError);
    const [row] = await rows(db);
    expect(row?.doc).not.toBeNull();
    expect(row?.sent_at).toBeNull();
    expect(await facturaAsked(db, ORDER, CHECK)).toBe(true);
  });

  it('a 401, 408 or 429 waits too', async () => {
    for (const status of [401, 408, 429]) {
      const db = await fresh();
      await ask(db);
      await expect(pushFacturas(db, () => Promise.reject(failure(status)))).rejects.toBeInstanceOf(
        ApiError,
      );
      expect((await rows(db))[0]?.doc).not.toBeNull();
    }
  });

  it('a final 422 drops the doc (the data is not kept) and goes on', async () => {
    const db = await fresh();
    await ask(db);
    await pushFacturas(db, () => Promise.reject(failure(422, 'validation_error')));
    const [row] = await rows(db);
    expect(row?.doc).toBeNull();
    expect(JSON.stringify(await rows(db))).not.toContain(EMAIL);
    expect(await facturaAsked(db, ORDER, CHECK)).toBe(true);
  });

  it('a snapshot keeps what waits, leaving the location drops it', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf({}));
    await ask(db);
    await applySnapshot(db, snapshotOf({}));
    expect(await rows(db)).toHaveLength(1);
    await clearLocal(db);
    expect(await rows(db)).toHaveLength(0);
  });
});

describe('the push cycle sends facturas after the sales', () => {
  const apiOf = (calls: string[], put: FacturaCall): PushApi => ({
    putFactura: (sent, body) => {
      calls.push('factura');
      return put(sent, body);
    },
    pushCash: () => Promise.resolve({ results: [], server_time: '2026-12-28T20:00:00Z' }),
    push: (_loc, orders) => {
      calls.push('sales');
      return Promise.resolve({
        results: orders.map((o) => ({ entity: 'order', id: o.id, outcome: 'applied' })),
        server_time: '2026-12-28T20:00:00Z',
      });
    },
  });

  const queueOrder = async (db: LocalDb) => {
    await applySnapshot(db, snapshotOf({ open_orders: [] }));
    const doc = order(7);
    await db.batch([
      {
        sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, ?, NULL, ?)`,
        params: [doc.id, doc.status, JSON.stringify(doc)],
      },
      {
        sql: `INSERT INTO order_pending (order_id, rev, queued_at) VALUES (?, 1, ?)`,
        params: [doc.id, T],
      },
    ]);
  };

  it('sends the sales first, then the factura; a 500 on it keeps the doc and throws last', async () => {
    const db = await fresh();
    await queueOrder(db);
    await ask(db);
    const calls: string[] = [];
    const api = apiOf(calls, () => Promise.reject(failure(500)));
    await expect(pushOutbox(db, api, LOCATION_ID, () => T)).rejects.toBeInstanceOf(ApiError);
    expect(calls).toEqual(['sales', 'factura']);
    expect((await rows(db))[0]?.doc).not.toBeNull();
  });

  it('a passing failure on the factura ends the cycle by throwing, after the sales', async () => {
    const db = await fresh();
    await queueOrder(db);
    await ask(db);
    const calls: string[] = [];
    const api = apiOf(calls, () => Promise.reject(failure(503, 'unavailable')));
    await expect(pushOutbox(db, api, LOCATION_ID, () => T)).rejects.toBeInstanceOf(ApiError);
    expect(calls).toEqual(['sales', 'factura']);
    expect((await rows(db))[0]?.doc).not.toBeNull();
  });

  it('a stalled order push (a 500) does not hold the factura back, and the order failure is the cause', async () => {
    const db = await fresh();
    await queueOrder(db);
    await ask(db);
    const calls: string[] = [];
    const api: PushApi = {
      ...apiOf(calls, (sent, body) => Promise.resolve(ack(body, sent))),
      push: () => {
        calls.push('sales');
        return Promise.reject(failure(500));
      },
    };
    const caught = await pushOutbox(db, api, LOCATION_ID, () => T).catch((e: unknown) => e);
    expect(caught).toMatchObject({ status: 500, operation: 'putFacturaRequest' });
    expect(calls).toEqual(['sales', 'factura']);
    expect((await rows(db))[0]?.doc).toBeNull();
  });

  it('a 200 goes through the cycle after the sales', async () => {
    const db = await fresh();
    await queueOrder(db);
    await ask(db);
    const calls: string[] = [];
    await pushOutbox(
      db,
      apiOf(calls, (sent, body) => Promise.resolve(ack(body, sent))),
      LOCATION_ID,
      () => T,
    );
    expect(calls).toEqual(['sales', 'factura']);
    expect((await rows(db))[0]?.doc).toBeNull();
  });
});
