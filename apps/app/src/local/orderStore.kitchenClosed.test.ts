import type { Order, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenStatement } from './kitchenCloseDb';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1837: while the kitchen reads closed, no send (not even the one that follows a payment) puts
// a kitchen dish on a ticket unless a manager's allowance names it.

const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(700, 'Cocina', 'kitchen');
const BARRA = station(701, 'Barra', 'bar');
const TACO = { ...PASTOR, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };
const PRINTER: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function tablet(closed: boolean) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
  );
  if (closed) {
    await db.batch([
      kitchenStatement({
        state: 'closed',
        changed_at: '2026-12-16T17:00:00.000Z',
        minutes: null,
        closes_at: '2026-12-16T17:00:00.000Z',
        ends_at: null,
        by: null,
      }),
    ]);
  }
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions: ['pos.sell'] },
    () => (clock += 1000),
    () => PRINTER,
  );
  let order: Order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id, qty: 1 },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  const sentIds = async () =>
    ((await readOrder(db, order.id))?.lines ?? [])
      .filter((l) => l.sent_at != null)
      .map((l) => l.menu_item_id);
  return { commands, order, sentIds };
}

describe('a send while the kitchen is closed (#1837)', () => {
  it('sends a kitchen dish with no allowance only when the kitchen is open', async () => {
    const open = await tablet(false);
    await open.commands.sendOrder(open.order.id, undefined, undefined, 'all');
    expect((await open.sentIds()).sort()).toEqual([BEBIDA.id, TACO.id].sort());
  });

  it('closed: the send that follows a payment sends the bar only', async () => {
    const t = await tablet(true);
    const result = await t.commands.sendOrder(t.order.id, undefined, undefined, 'all');
    expect(await t.sentIds()).toEqual([BEBIDA.id]);
    expect(result.sent.map((s) => s.stationName)).toEqual(['Barra']);
  });

  it('closed: the result names the dishes it held back', async () => {
    const t = await tablet(true);
    const kitchenLine = t.order.lines?.find((l) => l.menu_item_id === TACO.id);
    const result = await t.commands.sendOrder(t.order.id, undefined, undefined, 'all');
    expect(result.heldBack).toEqual([kitchenLine?.id]);
  });

  it('closed: a send after a payment sends every dish (the sale happened)', async () => {
    const t = await tablet(true);
    const result = await t.commands.sendOrder(t.order.id, undefined, undefined, 'all', {
      afterPayment: true,
    });
    expect((await t.sentIds()).sort()).toEqual([BEBIDA.id, TACO.id].sort());
    expect(result.heldBack ?? []).toEqual([]);
  });

  it('closed: a manager’s allowance lets exactly the dish it names go', async () => {
    const t = await tablet(true);
    const kitchenLine = t.order.lines?.find((l) => l.menu_item_id === TACO.id);
    await t.commands.allowKitchenClosed(t.order.id, [kitchenLine?.id ?? ''], {
      staffId: ANA.id,
      keys: { proofKey: new Uint8Array(32) },
    });
    await t.commands.sendOrder(t.order.id, undefined, undefined, 'all');
    expect((await t.sentIds()).sort()).toEqual([BEBIDA.id, TACO.id].sort());
  });
});
