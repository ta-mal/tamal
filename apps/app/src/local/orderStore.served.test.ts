import type { Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { kitchenWaitOf, servedTargets } from '../modules/pos/floor/kitchenWait';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1543: "Lista para servir" tapped on a tile is a `served` order event, from real sends.

const TABLE_ID = id(401);
const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(700, 'Cocina', 'kitchen');
const BARRA = station(701, 'Barra', 'bar');
const STATIONS = [COCINA, BARRA];
const TACO = { ...PASTOR, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: STATIONS, menu_items: [TACO, BEBIDA], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    {
      staffId: ANA.id,
      deviceId: id(900),
      folioPrefix: 'A',
      permissions: ['pos.sell', 'pos.kitchen'],
    },
    () => (clock += 1000),
    () => NO_PRINTER,
  );
  const cook = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: id(399), deviceId: id(900), folioPrefix: 'A', permissions: ['pos.kitchen'] },
    () => (clock += 1000),
    () => NO_PRINTER,
  );
  return { db, commands, cook, now: () => clock + 1000 };
}

/** A taco and a drink sent, and the cook's "Listo" on the taco only. */
async function tacoReady() {
  const rig = await tablet();
  let order = await rig.commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: TACO.id },
  );
  order = await rig.commands.addDish(
    { orderId: order.id, tableId: null },
    { menuItemId: BEBIDA.id },
  );
  await rig.commands.sendOrder(order.id);
  const taco = (await readOrder(rig.db, order.id))?.lines?.find((l) => l.menu_item_id === TACO.id);
  if (taco === undefined) throw new Error('the taco is not on the order');
  await rig.commands.markKitchenReady(order.id, COCINA.id, [taco.id]);
  return { ...rig, orderId: order.id, tacoId: taco.id };
}

describe('the served mark on the tablet', () => {
  it('the bar drink nobody marks does not hold the chip; one tap clears it', async () => {
    const { db, commands, now, orderId, tacoId } = await tacoReady();
    const before = await readOrder(db, orderId);
    if (before === null) throw new Error('no order');
    expect(kitchenWaitOf([before], now(), { stations: STATIONS })).toEqual({ state: 'ready' });

    const targets = servedTargets([before], now(), STATIONS);
    expect(targets).toEqual([{ orderId, lineIds: [tacoId] }]);
    for (const t of targets) await commands.markServed(t.orderId, t.lineIds);

    const after = await readOrder(db, orderId);
    if (after === null) throw new Error('no order');
    const served = (after.events ?? []).filter((e) => e.kind === 'served');
    expect(served).toHaveLength(1);
    expect(served[0]?.data).toEqual({ line_ids: [tacoId] });
    expect(served[0]?.by).toBe(ANA.id);
    expect(kitchenWaitOf([after], now(), { stations: STATIONS })).toBeNull();
    expect(after.status).toBe('open');
  });

  it('a dish sent after the tap starts the clock again', async () => {
    const { db, commands, now, orderId, tacoId } = await tacoReady();
    await commands.markServed(orderId, [tacoId]);
    await commands.addDish({ orderId, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(orderId);
    const again = await readOrder(db, orderId);
    if (again === null) throw new Error('no order');
    expect(kitchenWaitOf([again], now(), { stations: STATIONS })).toMatchObject({
      state: 'waiting',
    });
  });

  it('#1550: the mark carries the tap’s time, never one after its save', async () => {
    const { db, commands, now, orderId, tacoId } = await tacoReady();
    const tap = now() - 4_000;
    await commands.markServed(orderId, [tacoId], tap);
    const after = await readOrder(db, orderId);
    const served = (after?.events ?? []).filter((e) => e.kind === 'served');
    expect(served.map((e) => e.at)).toEqual([new Date(tap).toISOString()]);

    // A clock stepped back between the tap and the save: the save's own time, not a later one.
    const again = await tacoReady();
    const ahead = again.now() + 60_000;
    await again.commands.markServed(again.orderId, [again.tacoId], ahead);
    const capped = (await readOrder(again.db, again.orderId))?.events?.find(
      (e) => e.kind === 'served',
    );
    expect(Date.parse(capped?.at ?? '')).toBeLessThan(ahead);
  });

  it('someone who may not sell (a cook) cannot mark it', async () => {
    const { cook, orderId, tacoId } = await tacoReady();
    await expect(cook.markServed(orderId, [tacoId])).rejects.toThrow();
  });
});
