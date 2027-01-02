import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #2049: the server exempts a quick void only when it stored the send in an earlier push, so the
 * tablet pushes the send first and offers no quick void while the order still waits to go up.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const QUICK = {
  reasonCode: 'wrong_item',
  note: null,
  wasPrepared: false,
  quick: true,
  authorizer: null,
};

async function tablet(push?: (db: ReturnType<typeof openTestDb>) => Promise<void>) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA], menu_items: [TACO], staff: [ANA, VOID_MANAGER] }),
  );
  let clock = Date.parse('2026-12-29T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
    undefined,
    push === undefined ? undefined : () => push(db),
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id },
  );
  await commands.sendOrder(order.id);
  return { db, commands, orderId: order.id, lineId: order.lines?.[0]?.id ?? '' };
}

const pushed = async (db: ReturnType<typeof openTestDb>) => {
  await db.batch([{ sql: 'DELETE FROM order_pending' }]);
};

describe('a quick void waits for the send to reach the server (#2049)', () => {
  it('pushes the send first, then voids with no PIN, marked quick', async () => {
    const { db, commands, orderId, lineId } = await tablet(pushed);
    await commands.voidDish(orderId, lineId, QUICK);
    const gone = (await readOrder(db, orderId))?.lines?.[0]?.void;
    expect(gone).toMatchObject({ quick: true, was_prepared: false, authorized_by: null });
  });

  it('offline (the push does not get through): refused, the dish stays', async () => {
    const { db, commands, orderId, lineId } = await tablet(() => Promise.resolve());
    await expect(commands.voidDish(orderId, lineId, QUICK)).rejects.toMatchObject({
      code: 'quick_void_closed',
    });
    expect((await readOrder(db, orderId))?.lines?.[0]?.void ?? null).toBeNull();
  });

  it('with no sync engine and the order still waiting: refused', async () => {
    const { commands, orderId, lineId } = await tablet();
    await expect(commands.voidDish(orderId, lineId, QUICK)).rejects.toMatchObject({
      code: 'quick_void_closed',
    });
  });
});
