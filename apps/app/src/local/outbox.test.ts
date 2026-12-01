import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { centavos, type Order } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import {
  answerOf,
  confirmWaiting,
  fromServer,
  id,
  pullOf,
  readyStore,
  STAFF,
  T0,
  testStore,
  snapshotOf,
  theOrder,
  waitingBatch,
} from './fixtures.testing';
import { q } from './index';
import { digestOf } from './outbox';

const [ANA, BETO] = STAFF;
const AGUA = id(3, 3);

/** A cashier with an open drawer, and a way to sell and charge an order in one go. */
async function withDrawer() {
  const store = await readyStore();
  const cashier = store.local.actingAs(BETO);
  const shift = await cashier.openShift({ openingFloat: centavos(1000) });
  const sell = async (): Promise<Order> => {
    const opened = await cashier.openOrder({ channel: 'counter' });
    const order = await cashier.addLine(opened.id, { menuItemId: AGUA });
    await cashier.addPayment(order.id, { method: 'card', amount: order.totals.total });
    return cashier.closeOrder(order.id);
  };
  return { ...store, cashier, shift, sell };
}

describe('the pending queue', () => {
  it('gives what waits as one push: the open shift, then orders and cash movements, oldest first', async () => {
    const { local, clock } = await readyStore();
    const waiter = local.actingAs(ANA);
    const first = await waiter.openOrder({ channel: 'counter' });
    clock.now = T0 + 1000;
    const second = await waiter.openOrder({ channel: 'counter' });
    clock.now = T0 + 2000;
    const cashier = local.actingAs(BETO);
    const shift = await cashier.openShift({ openingFloat: centavos(1000) });
    const movement = await cashier.addCashMovement({
      kind: 'cash_in',
      amount: centavos(500),
      reasonCode: 'change',
    });
    clock.now = T0 + 3000;
    await waiter.addLine(second.id, { menuItemId: AGUA }); // changed last, waiting since 1000

    const batch = await waitingBatch(local);
    expect(batch.more).toBe(false);
    expect(batch.sent).toEqual([
      { entity: 'shift', id: shift.id, rev: 1 },
      { entity: 'order', id: first.id, rev: 1 },
      { entity: 'order', id: second.id, rev: 2 },
      { entity: 'cash_movement', id: movement.id, rev: 1 },
    ]);
    expect(batch.request.shifts).toEqual([shift]);
    expect(batch.request.orders.map((order) => order.lines?.length)).toEqual([0, 1]);
    expect(batch.request.cash_movements).toEqual([movement]);
    expect(batch.bytes).toBe(
      [shift, ...batch.request.orders, movement].reduce(
        (sum, doc) => sum + new TextEncoder().encode(JSON.stringify(doc)).length,
        0,
      ),
    );
    expect(await local.read(q.outbox())).toEqual({
      count: 4,
      oldestSince: T0,
      refused: 0,
      waiting: 4,
      oldestWaiting: T0,
    });
  });

  it('answers nothing, and writes nothing, when nothing waits', async () => {
    const { local, db } = await readyStore();
    const writes = db.statements.writes;
    expect(await local.outbox.next()).toBeNull();
    expect(db.statements.writes).toBe(writes);
  });

  it('keeps one push small: a hundred documents, half a megabyte, and says there is more', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    await Promise.all(Array.from({ length: 203 }, () => waiter.openOrder({ channel: 'counter' })));
    const batch = await waitingBatch(local);
    expect(batch.request.orders).toHaveLength(100);
    expect(batch.more).toBe(true);
    expect(batch.request.orders[0]?.folio).toBe('B-0001');
    await local.outbox.settle(batch, answerOf(batch));

    // Asked for as much as it likes, a push never goes over the contract's 200 orders.
    const wide = await waitingBatch(local, { maxDocuments: 1000, maxBytes: 50_000_000 });
    expect(wide.request.orders).toHaveLength(103);
    await local.outbox.release();
    const one = await waitingBatch(local, { maxDocuments: 1000, maxBytes: 1 });
    // Too small for anything: a batch still carries one document, or nothing would ever go.
    expect(one.request.orders.map((order) => order.folio)).toEqual(['B-0101']);
    await local.outbox.release();
    const byBytes = await waitingBatch(local, { maxBytes: wide.bytes / 2 });
    expect(byBytes.request.orders.length).toBeGreaterThan(40);
    expect(byBytes.request.orders.length).toBeLessThan(60);
    expect(byBytes.bytes).toBeLessThanOrEqual(wide.bytes / 2);
  });

  it('forgets a document once the server confirmed the revision that was sent', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    await waiter.openOrder({ channel: 'counter' });
    await waiter.openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    const [one, two] = batch.sent;
    if (!one || !two) throw new Error('two waiting');
    const report = await local.outbox.settle(batch, [
      { entity: 'order', id: one.id, outcome: 'applied' },
      { entity: 'order', id: two.id, outcome: 'unchanged' },
      // An answer about something that was never sent changes nothing.
      { entity: 'order', id: id(9, 404), outcome: 'applied' },
    ]);
    expect(report).toEqual({ confirmed: 2, refused: 0, flagged: 0, unanswered: 0 });
    expect((await local.read(q.outbox())).count).toBe(0);
    expect(await local.outbox.next()).toBeNull();
    // Confirming twice (the same answer arrives again) is harmless.
    await local.outbox.settle(batch, answerOf(batch));
    expect((await local.check()).problems).toEqual([]);
  });

  it('keeps waiting what the answer does not mention', async () => {
    const { local, db } = await readyStore();
    const waiter = local.actingAs(ANA);
    const one = await waiter.openOrder({ channel: 'counter' });
    await waiter.openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    const report = await local.outbox.settle(batch, [
      { entity: 'order', id: one.id, outcome: 'applied' },
    ]);
    expect(report).toMatchObject({ confirmed: 1, unanswered: 1 });
    expect(await db.query(`SELECT attempts FROM outbox`)).toEqual([{ attempts: 1 }]);
    expect((await waitingBatch(local)).sent).toHaveLength(1);
  });

  it("keeps a refused document with the server's message, and leaves it out until it changes", async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    const order = await waiter.openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    await local.outbox.settle(batch, [
      {
        entity: 'order',
        id: order.id,
        outcome: 'rejected',
        message: 'the document belongs to another location',
      },
    ]);
    // Never dropped: it is a sale. Not sent again as it is: it would be refused again.
    expect(await local.read(q.outbox())).toMatchObject({ count: 1, refused: 1, waiting: 0 });
    expect(await local.outbox.next()).toBeNull();
    expect(await local.read(q.order(order.id))).toEqual(order);
    expect((await local.read(q.outboxDetail())).refused).toEqual([
      {
        entity: 'order',
        id: order.id,
        folio: 'B-0001',
        since: T0,
        attempts: 1,
        error: 'the document belongs to another location',
      },
    ]);

    // The document changes (a fix, another line): it is worth sending again.
    await waiter.addLine(order.id, { menuItemId: AGUA });
    expect(await local.read(q.outbox())).toMatchObject({ count: 1, refused: 0 });
    expect((await waitingBatch(local)).sent).toEqual([{ entity: 'order', id: order.id, rev: 2 }]);
  });

  it('sends a refused document again when a person asks, one or all', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    const one = await waiter.openOrder({ channel: 'counter' });
    const two = await waiter.openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    await local.outbox.settle(batch, answerOf(batch, 'rejected'));
    expect(await local.outbox.next()).toBeNull();

    expect(await local.outbox.retryRefused({ entity: 'order', id: two.id })).toBe(1);
    expect((await waitingBatch(local)).sent.map((sent) => sent.id)).toEqual([two.id]);
    expect(await local.outbox.retryRefused()).toBe(1);
    await local.outbox.release();
    expect((await waitingBatch(local)).sent.map((sent) => sent.id)).toEqual([one.id, two.id]);
    expect(await local.outbox.retryRefused()).toBe(0);
  });

  it('counts the pushes that did not arrive, and marks a push the server calls invalid', async () => {
    const { local, db } = await readyStore();
    const waiter = local.actingAs(ANA);
    await waiter.openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    await local.outbox.attempted(batch);
    await local.outbox.attempted(batch);
    expect(await db.query(`SELECT attempts, error FROM outbox`)).toEqual([
      { attempts: 2, error: null },
    ]);
    expect(await waitingBatch(local)).toMatchObject({ key: batch.key, attempts: 2 });

    await local.outbox.refuse(batch, '422: lines.0.qty: not a plain decimal string');
    expect(await db.query(`SELECT attempts, error FROM outbox`)).toEqual([
      { attempts: 3, error: '422: lines.0.qty: not a plain decimal string' },
    ]);
    expect(await local.outbox.next()).toBeNull();
    expect(await db.query(`SELECT key FROM outbox_batch`)).toEqual([]);
  });

  it('tells its listeners when what waits changes, and not when a push merely failed', async () => {
    const { local } = await readyStore();
    const told: boolean[] = [];
    local.subscribe((changed) => told.push(changed.has('outbox')));
    await local.actingAs(ANA).openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    await local.outbox.attempted(batch);
    await local.outbox.settle(batch, answerOf(batch));
    expect(told).toEqual([true, true]);
  });
});

describe('the batch on its way', () => {
  it('is the same, under the same key, until it is settled', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    await waiter.openOrder({ channel: 'counter' });
    const first = await waitingBatch(local);
    expect(first.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.attempts).toBe(0);

    // A sale made while the push is on its way waits for the next one.
    const later = await waiter.openOrder({ channel: 'counter' });
    const again = await waitingBatch(local);
    expect(again).toEqual({ ...first, more: true });

    await local.outbox.settle(again, answerOf(again));
    const next = await waitingBatch(local);
    expect(next.key).not.toBe(first.key);
    expect(next.sent.map((sent) => sent.id)).toEqual([later.id]);
  });

  it('survives the app being closed between sending and hearing the answer', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tamal-outbox-'));
    const file = path.join(dir, 'tamal.db');
    const before = testStore(file);
    await before.local.incoming.snapshot(snapshotOf());
    await before.local.device.pair('B');
    await before.local.actingAs(ANA).openOrder({ channel: 'counter' });
    const sent = await waitingBatch(before.local);
    before.db.close();

    // Another run of the app, on the same file.
    const after = testStore(file);
    const again = await waitingBatch(after.local);
    expect(again).toEqual(sent);
    after.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is forgotten when one of its documents changes: other content, another key', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    const order = await waiter.openOrder({ channel: 'counter' });
    const first = await waitingBatch(local);
    await waiter.addLine(order.id, { menuItemId: AGUA });
    const second = await waitingBatch(local);
    expect(second.key).not.toBe(first.key);
    expect(second.sent).toEqual([{ entity: 'order', id: order.id, rev: 2 }]);

    // The answer to the first push arrives late: it confirms nothing of the second.
    await local.outbox.settle(first, answerOf(first));
    expect((await local.read(q.outbox())).count).toBe(1);
    expect(await waitingBatch(local)).toEqual(second);
  });

  it("is forgotten when a pull merges another device's change into one of its documents", async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    const opened = await waiter.openOrder({ channel: 'counter' });
    await confirmWaiting(local);
    await local.incoming.pull(pullOf('11', { orders: [fromServer(opened)] }));
    await waiter.addLine(opened.id, { menuItemId: AGUA });
    const first = await waitingBatch(local);

    // The server's copy changed meanwhile (a note from the back office of another device).
    const theirs: Order = fromServer({
      ...opened,
      note: 'Sin hielo',
      changed_at: { ...opened.changed_at, note: '2026-12-01T20:00:09.000000Z' },
      updated_at: '2026-12-01T20:00:09.000000Z',
    });
    await local.incoming.pull(pullOf('12', { orders: [theirs] }));
    expect((await theOrder(local, opened.id)).note).toBe('Sin hielo');

    // Same revision, other content: the key names a content, so it cannot be kept.
    const second = await waitingBatch(local);
    expect(second.sent).toEqual(first.sent);
    expect(second.key).not.toBe(first.key);
    expect(second.request.orders[0]?.note).toBe('Sin hielo');
  });

  it('is made again, smaller, when the loop asks for less', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    await Promise.all(Array.from({ length: 8 }, () => waiter.openOrder({ channel: 'counter' })));
    const whole = await waitingBatch(local);
    expect(whole.sent).toHaveLength(8);
    const half = await waitingBatch(local, { maxDocuments: 4 });
    expect(half.sent).toEqual(whole.sent.slice(0, 4));
    expect(half.key).not.toBe(whole.key);
    expect(half.more).toBe(true);
    // Asking for more again does not undo it: this batch is on its way.
    expect(await waitingBatch(local)).toEqual(half);
  });
});

describe('a shift and what points at it', () => {
  it('sends the open shift before its payments, and the closed one with the last of them', async () => {
    const { local, cashier, shift, sell } = await withDrawer();
    const orders = [await sell(), await sell(), await sell()];
    const movement = await cashier.addCashMovement({
      kind: 'cash_out',
      amount: centavos(300),
      reasonCode: 'change',
    });

    // One document at a time, as when the loop narrows a push down.
    const one = { maxDocuments: 1 };
    const first = await waitingBatch(local, one);
    expect(first.sent).toEqual([{ entity: 'shift', id: shift.id, rev: 1 }]);
    await local.outbox.settle(first, answerOf(first));

    // The drawer is counted and closed while its payments still wait.
    await cashier.closeShift(shift.id, { countedCash: centavos(700) });
    const sentInOrder: string[] = [];
    for (;;) {
      const batch = await local.outbox.next(one);
      if (batch === null) break;
      sentInOrder.push(...batch.sent.map((sent) => sent.id));
      await local.outbox.settle(batch, answerOf(batch));
    }
    // The closed shift goes last: a payment that arrives after it is flagged `shift_closed`.
    expect(sentInOrder).toEqual([...orders.map((order) => order.id), movement.id, shift.id]);
  });

  it('sends the closed shift in the same push as its last payments when they fit', async () => {
    const { local, cashier, shift, sell } = await withDrawer();
    const order = await sell();
    await cashier.closeShift(shift.id, { countedCash: centavos(1000) });
    const batch = await waitingBatch(local);
    expect(batch.sent.map((sent) => sent.id)).toEqual([order.id, shift.id]);
    expect(batch.request.shifts[0]?.status).toBe('closed');
  });

  it('holds the closed shift back when a payment of it is left behind for size, not for count', async () => {
    const { local, cashier, shift, sell } = await withDrawer();
    const first = await sell();
    await sell();
    await local.outbox.settle(await waitingBatch(local, { maxDocuments: 1 }), [
      { entity: 'shift', id: shift.id, outcome: 'applied' },
    ]);
    await cashier.closeShift(shift.id, { countedCash: centavos(1000) });
    const whole = await waitingBatch(local);
    expect(whole.sent).toHaveLength(3);
    await local.outbox.release();

    // Room for the first order and for the small shift document, not for the second order.
    const bytesOf = (doc: unknown) => new TextEncoder().encode(JSON.stringify(doc)).length;
    const room = bytesOf(whole.request.orders[0]) + bytesOf(whole.request.shifts[0]) + 10;
    const batch = await waitingBatch(local, { maxBytes: room });
    expect(batch.sent.map((sent) => sent.id)).toEqual([first.id]);
    expect(batch.more).toBe(true);
  });

  it('does not let a refused order hold its shift back for ever', async () => {
    const { local, cashier, shift, sell } = await withDrawer();
    const order = await sell();
    const first = await waitingBatch(local);
    await local.outbox.settle(first, [
      { entity: 'shift', id: shift.id, outcome: 'applied' },
      { entity: 'order', id: order.id, outcome: 'rejected', message: 'not this one' },
    ]);
    await cashier.closeShift(shift.id, { countedCash: centavos(1000) });
    expect((await waitingBatch(local)).sent.map((sent) => sent.id)).toEqual([shift.id]);
  });
});

describe('what the server said about a document', () => {
  it('is kept for a manager, and goes away when the server says the document is right again', async () => {
    const { local, clock } = await readyStore();
    const waiter = local.actingAs(ANA);
    const order = await waiter.openOrder({ channel: 'counter' });
    const batch = await waitingBatch(local);
    clock.now = T0 + 5000;
    const report = await local.outbox.settle(
      batch,
      answerOf(batch, 'merged', ['duplicate_folio', 'sync_conflict']),
    );
    expect(report).toMatchObject({ confirmed: 1, flagged: 1 });
    const flagged = {
      entity: 'order',
      id: order.id,
      folio: 'B-0001',
      flags: ['duplicate_folio', 'sync_conflict'],
      at: T0 + 5000,
    };
    expect((await local.read(q.outboxDetail())).flagged).toEqual([flagged]);

    // The pull brings the order as the server holds it: its flags are the latest word.
    const onServer: Order = fromServer({ ...order, flags: ['duplicate_folio'] });
    await local.incoming.pull(pullOf('11', { orders: [onServer] }));
    expect((await local.read(q.outboxDetail())).flagged).toEqual([
      { ...flagged, flags: ['duplicate_folio'] },
    ]);

    // Pushed again later, and the server has nothing to say any more.
    await waiter.addLine(order.id, { menuItemId: AGUA });
    const second = await waitingBatch(local);
    await local.outbox.settle(second, answerOf(second, 'merged'));
    expect((await local.read(q.outboxDetail())).flagged).toEqual([]);
  });
});

describe('the fingerprint of a batch', () => {
  it('is the same for the same texts and different for any other', () => {
    expect(digestOf(['a', 'b'])).toBe(digestOf(['a', 'b']));
    expect(digestOf(['a', 'b'])).toMatch(/^[0-9a-f]{16}$/);
    const others = [['ab'], ['a', 'c'], ['b', 'a'], ['a', 'b', ''], ['a', 'b '], []];
    const seen = new Set(others.map(digestOf));
    expect(seen.size).toBe(others.length);
    expect(seen.has(digestOf(['a', 'b']))).toBe(false);
  });
});
