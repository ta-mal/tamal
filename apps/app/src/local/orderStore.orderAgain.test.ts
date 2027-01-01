import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * TM-2195 (proposed, recommended default, waiter loop r140): "Volver a pedir" on the notice of a
 * Rehacer that another tablet's void cancelled adds the voided dish again as a new unsent line,
 * ready to send, at today's price. The void stands; nothing comes back on the bill on its own.
 */
const WHO = {
  // A manager who may void on her own name, so the void needs no PIN proof here.
  staffId: VOID_MANAGER.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.void'] as Permission[],
};
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function voidedDish() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [{ ...PASTOR, station_id: COCINA.id }],
      staff: [VOID_MANAGER],
    }),
  );
  let clock = Date.parse('2026-12-29T20:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 1, note: 'Sin cebolla' },
  );
  await commands.sendOrder(order.id);
  const [line] = (await readOrder(db, order.id))?.lines ?? [];
  if (line === undefined) throw new Error('no line');
  await commands.voidDish(order.id, line.id, {
    reasonCode: 'wrong_item',
    note: null,
    wasPrepared: false,
    authorizer: null,
  });
  return { db, commands, orderId: order.id, lineId: line.id };
}

describe('"Volver a pedir" a dish whose Rehacer a void cancelled (TM-2195)', () => {
  it('adds the voided dish again as a new unsent line; the void stands', async () => {
    const { db, commands, orderId, lineId } = await voidedDish();
    const result = await commands.repeatRound(orderId, [lineId], null, { voided: true });
    expect(result.added).toHaveLength(1);
    const lines = (await readOrder(db, orderId))?.lines ?? [];
    const copy = lines.find((line) => line.id === result.added[0]);
    expect(copy?.sent_at).toBeNull();
    expect(copy?.void).toBeNull();
    expect(copy?.menu_item_id).toBe(PASTOR.id);
    expect(copy?.note).toBe('Sin cebolla');
    expect(lines.find((line) => line.id === lineId)?.void).not.toBeNull();
  });

  it('"Repetir" still never copies a voided dish', async () => {
    const { commands, orderId, lineId } = await voidedDish();
    const result = await commands.repeatRound(orderId, [lineId]);
    expect(result.added).toEqual([]);
  });
});
