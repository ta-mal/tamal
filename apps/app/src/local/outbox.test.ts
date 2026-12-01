import { centavos, type PushResult } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { id, readyStore, STAFF, T0 } from './fixtures.testing';
import { q } from './index';
import type { SentDocument } from './outbox';

const [ANA, BETO] = STAFF;
const AGUA = id(3, 3);

const answer = (sent: readonly SentDocument[], outcome: PushResult['outcome']): PushResult[] =>
  sent.map((each) => ({ entity: each.entity, id: each.id, outcome }));

describe('the pending queue', () => {
  it('gives what waits as one push: shifts, then orders, then cash movements, oldest first', async () => {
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

    const batch = await local.outbox.next();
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
    expect(await local.read(q.outbox())).toEqual({ count: 4, oldestSince: T0, refused: 0 });
  });

  it("keeps one push within the contract's limits, and says there is more", async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    await Promise.all(Array.from({ length: 203 }, () => waiter.openOrder({ channel: 'counter' })));
    const batch = await local.outbox.next();
    expect(batch.request.orders).toHaveLength(200);
    expect(batch.more).toBe(true);
    expect(batch.request.orders[0]?.folio).toBe('B-0001');
    await local.outbox.settle(batch.sent, answer(batch.sent, 'applied'));
    const rest = await local.outbox.next();
    expect(rest.request.orders.map((order) => order.folio)).toEqual(['B-0201', 'B-0202', 'B-0203']);
    expect(rest.more).toBe(false);
  });

  it('forgets a document once the server confirmed the revision that was sent', async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    await waiter.openOrder({ channel: 'counter' });
    await waiter.openOrder({ channel: 'counter' });
    const batch = await local.outbox.next();
    const [one, two] = batch.sent;
    if (!one || !two) throw new Error('two waiting');
    await local.outbox.settle(batch.sent, [
      { entity: 'order', id: one.id, outcome: 'applied' },
      { entity: 'order', id: two.id, outcome: 'unchanged' },
      // An answer about something that was never sent changes nothing.
      { entity: 'order', id: id(9, 404), outcome: 'applied' },
    ]);
    expect((await local.read(q.outbox())).count).toBe(0);
    expect((await local.outbox.next()).sent).toEqual([]);
    // Confirming twice (the same answer arrives again) is harmless.
    await local.outbox.settle(batch.sent, answer(batch.sent, 'applied'));
    expect((await local.check()).problems).toEqual([]);
  });

  it("keeps a refused document with the server's message, and leaves it out until it changes", async () => {
    const { local } = await readyStore();
    const waiter = local.actingAs(ANA);
    const order = await waiter.openOrder({ channel: 'counter' });
    const batch = await local.outbox.next();
    await local.outbox.settle(batch.sent, [
      {
        entity: 'order',
        id: order.id,
        outcome: 'rejected',
        message: 'the document belongs to another location',
      },
    ]);
    // Never dropped: it is a sale. Not sent again as it is: it would be refused again.
    expect(await local.read(q.outbox())).toMatchObject({ count: 1, refused: 1 });
    expect((await local.outbox.next()).sent).toEqual([]);
    expect(await local.read(q.order(order.id))).toEqual(order);

    // The document changes (a fix, another line): it is worth sending again.
    await waiter.addLine(order.id, { menuItemId: AGUA });
    expect(await local.read(q.outbox())).toMatchObject({ count: 1, refused: 0 });
    expect((await local.outbox.next()).sent).toEqual([{ entity: 'order', id: order.id, rev: 2 }]);
  });

  it('counts the pushes that did not arrive, and marks a push the server calls invalid', async () => {
    const { local, db } = await readyStore();
    const waiter = local.actingAs(ANA);
    await waiter.openOrder({ channel: 'counter' });
    const batch = await local.outbox.next();
    await local.outbox.attempted(batch.sent);
    await local.outbox.attempted(batch.sent);
    expect(await db.query(`SELECT attempts, error FROM outbox`)).toEqual([
      { attempts: 2, error: null },
    ]);
    expect((await local.outbox.next()).sent).toHaveLength(1);

    await local.outbox.refuse(batch.sent, '422: lines.0.qty: not a plain decimal string');
    expect(await db.query(`SELECT attempts, error FROM outbox`)).toEqual([
      { attempts: 3, error: '422: lines.0.qty: not a plain decimal string' },
    ]);
    expect((await local.outbox.next()).sent).toEqual([]);
  });

  it('tells its listeners when what waits changes', async () => {
    const { local } = await readyStore();
    const told: boolean[] = [];
    local.subscribe((changed) => told.push(changed.has('outbox')));
    await local.actingAs(ANA).openOrder({ channel: 'counter' });
    const batch = await local.outbox.next();
    await local.outbox.settle(batch.sent, answer(batch.sent, 'applied'));
    expect(told).toEqual([true, true]);
  });
});
