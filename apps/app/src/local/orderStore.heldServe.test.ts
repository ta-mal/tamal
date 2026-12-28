import type { Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1762: a "Lista para servir" tap a closed page wrote down is saved by the device when the tablet
 * opens again, in the tapper's name, at the tap's time, with the tap's event id: saving it twice,
 * or after the floor saved it, adds one `served` event in all.
 */

const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};
const DEVICE = id(900);
const EVENT = '0190f0a0-0000-7000-8000-000000000001';

async function sentTaco() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ stations: [COCINA], menu_items: [TACO], staff: [ANA] }));
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const tick = () => (clock += 1000);
  const ana = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: DEVICE, folioPrefix: 'A', permissions: ['pos.sell'] },
    tick,
    () => NO_PRINTER,
  );
  const device = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: 'device', deviceId: DEVICE, folioPrefix: '', permissions: [] },
    tick,
    () => NO_PRINTER,
  );
  const order = await ana.addDish({ orderId: null, tableId: id(401) }, { menuItemId: TACO.id });
  await ana.sendOrder(order.id);
  const taco = (await readOrder(db, order.id))?.lines?.[0];
  if (taco === undefined) throw new Error('the taco is not on the order');
  return { db, ana, device, orderId: order.id, tacoId: taco.id, tappedAt: clock - 500 };
}

const served = async (db: Parameters<typeof readOrder>[0], orderId: string) =>
  ((await readOrder(db, orderId))?.events ?? []).filter((e) => e.kind === 'served');

describe('a served tap a closed page left (#1762)', () => {
  it('is saved in the tapper’s name at the tap’s time, once however often it is saved', async () => {
    const { db, device, orderId, tacoId, tappedAt } = await sentTaco();
    const mark = { orderId, lineIds: [tacoId], eventId: EVENT, by: ANA.id, tappedAt };
    await device.saveHeldServedForDevice(mark);
    await device.saveHeldServedForDevice(mark);
    const events = await served(db, orderId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      id: EVENT,
      by: ANA.id,
      device_id: DEVICE,
      at: new Date(tappedAt).toISOString(),
      data: { line_ids: [tacoId] },
    });
  });

  it('adds nothing when the floor saved that tap before the tablet closed', async () => {
    const { db, ana, device, orderId, tacoId, tappedAt } = await sentTaco();
    await ana.markServed(orderId, [tacoId], tappedAt, [], EVENT);
    await device.saveHeldServedForDevice({
      orderId,
      lineIds: [tacoId],
      eventId: EVENT,
      by: ANA.id,
      tappedAt,
    });
    expect((await served(db, orderId)).map((e) => e.id)).toEqual([EVENT]);
  });

  it('is refused for a tapper this tablet does not know may sell', async () => {
    const { db, device, orderId, tacoId, tappedAt } = await sentTaco();
    const mark = { orderId, lineIds: [tacoId], eventId: EVENT, by: id(399), tappedAt };
    await expect(device.saveHeldServedForDevice(mark)).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
    expect(await served(db, orderId)).toEqual([]);
  });
});
