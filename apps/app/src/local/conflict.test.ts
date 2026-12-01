import { centavos, type Order, type Shift } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import {
  addLine,
  closeShift,
  instantOf,
  mergeOrder,
  moveToTable,
  setOrderNote,
  voidLine,
} from '@tamal/pos-documents';
import { DEVICES, GROUPS } from '@tamal/pos-documents/testing';
import { describe, expect, it } from 'vitest';
import {
  fromServer,
  id,
  ITEMS,
  liveLines,
  nth,
  pullOf,
  readyStore,
  STAFF,
  T0,
  TABLES,
  theOrder,
} from './fixtures.testing';
import { q } from './index';

/**
 * A pull brings the server's version of a document that this device also changed and has not
 * pushed yet. Nothing of either side may be lost (docs/tamal/06-local-data.md, section 5).
 */

const [ANA, BETO, MARISOL] = STAFF;
const TACO = id(3, 1);
const GRINGA = id(3, 2);
const AGUA = id(3, 3);
const [, gringaItem, aguaItem] = ITEMS;

/** The other device: a second waiter's phone, with its own clock. */
const phone = (ms: number) => ({ by: BETO, deviceId: DEVICES[1], now: ms });

/** An open order both devices hold, as the server sent it to each. */
async function sharedOrder() {
  const store = await readyStore();
  const pos = store.local.actingAs(ANA);
  const opened = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[0].id, guests: 2 });
  const withLine = await pos.addLine(opened.id, { menuItemId: GRINGA });
  // The server confirmed it, and its copy came back: nothing is waiting.
  const batch = await store.local.outbox.next();
  await store.local.outbox.settle(
    batch.sent,
    batch.sent.map((sent) => ({ ...sent, outcome: 'applied' as const })),
  );
  const onServer = fromServer(withLine);
  await store.local.incoming.pull(pullOf('11', { orders: [onServer] }));
  expect((await store.local.read(q.outbox())).count).toBe(0);
  return { ...store, pos, orderId: opened.id, onServer };
}

describe('a pulled order with local changes that were not pushed', () => {
  it('keeps the lines of both devices, and stays pending', async () => {
    const { local, pos, orderId, onServer, clock } = await sharedOrder();
    if (!aguaItem) throw new Error('fixtures');

    // Here: the waiter adds a dish. It is saved and waits in the outbox.
    clock.now = T0 + 10_000;
    await pos.addLine(orderId, { menuItemId: TACO, options: [{ optionId: id(5, 1) }] });
    // There: the other device added a drink, pushed it, and the server merged it.
    const theirs = fromServer(addLine(onServer, { item: aguaItem }, phone(T0 + 8000)));

    const report = await local.incoming.pull(pullOf('12', { orders: [theirs] }));
    expect(report).toMatchObject({ orders: 1, merged: 1, failed: [] });

    const order = await theOrder(local, orderId);
    expect(order.lines?.map((line) => [line.name, line.device_id === DEVICES[1]])).toEqual([
      ['Gringa', false],
      ['Agua de jamaica', true],
      ['Taco al pastor', false],
    ]);
    expect(order.totals.total).toBe(6500 + 3000 + 2800);
    expect(totalsMatch(order)).toBe(true);
    // Exactly what the server will hold once this device pushes.
    const mine = { ...order, lines: order.lines?.filter((line) => line.device_id !== DEVICES[1]) };
    expect(order).toEqual(mergeOrder(theirs, mine as Order));

    // Still waiting, at the revision that was waiting: the push sends the merged document.
    const batch = await local.outbox.next();
    expect(batch.sent).toEqual([{ entity: 'order', id: orderId, rev: 3 }]);
    expect(batch.request.orders[0]?.lines).toHaveLength(3);
    expect((await local.check()).problems).toEqual([]);
  });

  it('settles each fact by its own clock: a later change wins, an untouched fact is not undone', async () => {
    const { local, pos, orderId, onServer, clock } = await sharedOrder();
    // Here, at 14:00:10: the note. There, at 14:00:20: the table, and another note at 14:00:05.
    clock.now = T0 + 10_000;
    await pos.setOrderNote(orderId, 'sin picante');
    let theirs = setOrderNote(onServer, 'alérgico a la nuez', phone(T0 + 5000));
    theirs = moveToTable(theirs, TABLES[2], phone(T0 + 20_000));

    await local.incoming.pull(pullOf('12', { orders: [fromServer(theirs)] }));
    const order = await theOrder(local, orderId);
    // The table moved there and was never touched here: it moves here too.
    expect(order.table_label).toBe('Terraza ñ');
    // The note was written last here: this device's stands.
    expect(order.note).toBe('sin picante');
    expect(order.changed_at).toMatchObject({
      note: instantOf(T0 + 10_000),
      table: instantOf(T0 + 20_000),
    });
    expect(order.events?.map((event) => event.kind)).toEqual(['opened', 'table_changed']);
  });

  it("keeps the earliest of two voids of the same line: a set-once fact is the server's", async () => {
    const { local, pos, orderId, onServer, clock } = await sharedOrder();
    const lineId = onServer.lines?.[0]?.id ?? '';
    // Here at 14:00:30, there at 14:00:10 (earlier): both took the same line off.
    clock.now = T0 + 30_000;
    await pos.voidLine(orderId, lineId, { reasonCode: 'wrong_item', wasPrepared: false });
    const theirs = voidLine(
      onServer,
      lineId,
      { reasonCode: 'customer_left', wasPrepared: true, authorizedBy: MARISOL },
      phone(T0 + 10_000),
    );
    await local.incoming.pull(pullOf('12', { orders: [fromServer(theirs)] }));
    const order = await theOrder(local, orderId);
    expect(order.lines?.[0]?.void).toMatchObject({
      at: instantOf(T0 + 10_000),
      by: BETO,
      reason_code: 'customer_left',
      was_prepared: true,
    });
    expect(liveLines(order)).toEqual([]);
  });

  it('shows a closed order as closed even if this device added a line meanwhile', async () => {
    const { local, pos, orderId, onServer, clock } = await sharedOrder();
    clock.now = T0 + 10_000;
    await pos.addLine(orderId, { menuItemId: AGUA });
    // The cashier's device charged the gringa and closed the order.
    const closed: Order = fromServer({
      ...onServer,
      status: 'closed',
      closed_at: instantOf(T0 + 9000),
      updated_at: instantOf(T0 + 9000),
      flags: ['clock_skew'],
    });
    await local.incoming.pull(pullOf('12', { orders: [closed] }));
    const order = await theOrder(local, orderId);
    expect(order.status).toBe('closed');
    // The line added here is kept, and owed: the server will flag it for a manager
    // (`sync_conflict`). The flags on the device are the server's, never its own.
    expect(order.lines).toHaveLength(2);
    expect(order.totals.due).toBe(9500);
    expect(order.flags).toEqual(['clock_skew']);
    expect((await local.read(q.openOrders())).map((each) => each.id)).not.toContain(orderId);
    expect((await local.read(q.outbox())).count).toBe(1);
  });

  it("once the push is confirmed, the server's document replaces the merged one as it comes", async () => {
    const { local, pos, orderId, onServer, clock } = await sharedOrder();
    if (!aguaItem) throw new Error('fixtures');
    clock.now = T0 + 10_000;
    await pos.addLine(orderId, { menuItemId: GRINGA });
    const theirs = fromServer(addLine(onServer, { item: aguaItem }, phone(T0 + 8000)));
    await local.incoming.pull(pullOf('12', { orders: [theirs] }));

    // #143 pushes; the server merges; the pull brings the server's own copy, with its flags.
    const batch = await local.outbox.next();
    await local.outbox.settle(
      batch.sent,
      batch.sent.map((sent) => ({ ...sent, outcome: 'merged' as const })),
    );
    const merged = await theOrder(local, orderId);
    const fromTheServer: Order = fromServer({ ...merged, flags: ['unknown_staff'] });
    await local.incoming.pull(pullOf('13', { orders: [fromTheServer] }));
    expect(await local.read(q.order(orderId))).toEqual(fromTheServer);
    expect((await local.read(q.outbox())).count).toBe(0);
  });

  it('a change made while a push was on its way stays pending when the push is confirmed', async () => {
    const { local, pos, orderId } = await sharedOrder();
    await pos.addLine(orderId, { menuItemId: AGUA });
    const batch = await local.outbox.next(); // the push leaves with revision 3
    await pos.addLine(orderId, { menuItemId: GRINGA }); // and the waiter taps again
    await local.outbox.settle(
      batch.sent,
      batch.sent.map((sent) => ({ ...sent, outcome: 'merged' as const })),
    );
    // The answer was about revision 3. Revision 4 still waits.
    expect((await local.outbox.next()).sent).toEqual([{ entity: 'order', id: orderId, rev: 4 }]);
    // And a pull that brings the server's copy (without the last tap) loses nothing.
    const now = await theOrder(local, orderId);
    const server: Order = fromServer({ ...now, lines: (now.lines ?? []).slice(0, 2) });
    await local.incoming.pull(pullOf('12', { orders: [server] }));
    expect(liveLines(await theOrder(local, orderId))).toHaveLength(3);
  });

  it('keeps its own version, untouched and pending, when the two cannot be merged', async () => {
    const { local, pos, orderId, onServer } = await sharedOrder();
    if (!gringaItem) throw new Error('fixtures');
    const mine = await pos.addLine(orderId, { menuItemId: AGUA });
    // The server's copy carries a line whose amount is beyond what the contract can carry:
    // the money rules refuse to compute the merged order, here as they would there.
    const huge = { ...gringaItem, price: centavos(Number.MAX_SAFE_INTEGER) };
    const another = (n: number) =>
      nth(addLine(onServer, { item: gringaItem, groups: GROUPS }, phone(T0 + n)).lines ?? [], 1);
    const theirs = fromServer({
      ...onServer,
      lines: [
        ...(onServer.lines ?? []),
        { ...another(1), unit_price: huge.price },
        { ...another(2), unit_price: huge.price },
      ],
    });
    const report = await local.incoming.pull(pullOf('12', { orders: [theirs] }));
    expect(report.failed).toEqual([orderId]);
    expect(await local.read(q.order(orderId))).toEqual(mine);
    expect((await local.read(q.outbox())).count).toBe(1);
    // The rest of the page was applied, and the cursor moved: one order never blocks the sync.
    expect(await local.incoming.cursor()).toBe('12');
  });
});

describe('a pulled shift or cash movement with local changes', () => {
  it('keeps the earliest of two closes of a shift', async () => {
    const { local, clock } = await readyStore();
    const cashier = local.actingAs(BETO);
    const opened = await cashier.openShift({ openingFloat: centavos(100000) });
    const onServer = fromServer(opened);
    clock.now = T0 + 60_000;
    await cashier.closeShift(opened.id, { countedCash: centavos(100000) });
    // A manager closed it from the office five seconds before.
    const theirs: Shift = fromServer(
      closeShift(
        onServer,
        { countedCash: centavos(99000), expectedCash: centavos(100000) },
        { by: MARISOL, deviceId: DEVICES[2], now: T0 + 55_000 },
      ),
    );
    await local.incoming.pull(pullOf('11', { shifts: [theirs] }));
    const cash = await local.read(q.shiftCash(opened.id));
    expect(cash?.shift.close).toMatchObject({
      by: MARISOL,
      counted_cash: 99000,
      difference: -1000,
    });
    expect(cash?.shift.status).toBe('closed');
    expect((await local.read(q.outbox())).count).toBe(1);
  });

  it("takes the server's version of a cash movement, with the flags it got on arrival", async () => {
    const { local } = await readyStore();
    const cashier = local.actingAs(BETO);
    await cashier.openShift({ openingFloat: centavos(100000) });
    const movement = await cashier.addCashMovement({
      kind: 'cash_out',
      amount: centavos(5000),
      reasonCode: 'supplies',
    });
    await local.incoming.pull(
      pullOf('11', { cash_movements: [fromServer({ ...movement, flags: ['shift_closed'] })] }),
    );
    const cash = await local.read(q.shiftCash(movement.shift_id));
    expect(cash?.movements[0]?.flags).toEqual(['shift_closed']);
    expect(cash?.cashOut).toBe(5000);
  });
});
