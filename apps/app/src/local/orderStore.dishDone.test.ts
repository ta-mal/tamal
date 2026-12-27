import type { Order, Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readOrder } from './queries';

/**
 * #1712 (proposed, recommended default "listo-por-platillo", waiter loop r28): a real tablet
 * marks one dish of a Cocina ticket done and takes one dish back, saved as order facts like
 * "Listo" and "Volver a cocina", with `pos.kitchen` only.
 */

const TABLE_ID = id(401);
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const GRINGA_C = { ...GRINGA, station_id: COCINA.id };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};
const KITCHEN = new Map([
  [ANA.id, true],
  [id(399), true],
]);

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA], menu_items: [TACO, GRINGA_C], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const tick = () => (clock += 1000);
  const as = (permissions: Permission[], staffId = id(399)) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId, deviceId: id(900), folioPrefix: 'A', permissions },
      tick,
      () => NO_PRINTER,
    );
  const commands = as(['pos.sell', 'pos.kitchen'], ANA.id);
  const now = () => clock + 1000;
  let order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: GRINGA_C.id, qty: 2 },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
  await commands.sendOrder(order.id);
  const ticket = async () => {
    const orders = await readKitchenOrders(db, now());
    return kitchenTickets(orders, [COCINA], COCINA.id, now(), KITCHEN)[0];
  };
  const listas = async () =>
    readyTickets(await readKitchenOrders(db, now()), [COCINA], COCINA.id, now(), KITCHEN);
  return { db, order, as, ticket, listas };
}

const kinds = (order: Order | null | undefined, kind: string) =>
  (order?.events ?? []).filter((e) => e.kind === kind);

describe('one dish done and taken back on a real tablet (#1712)', () => {
  it('a cook marks the Gringas done, then Deshacer takes only them back', async () => {
    const { db, order, as, ticket } = await tablet();
    const cook = as(['pos.kitchen']);
    const before = await ticket();
    const [gringas, pastor] = before?.lines ?? [];
    await cook.markKitchenReady(order.id, COCINA.id, [gringas?.id ?? '']);
    const after = await ticket();
    expect(after?.lines.map((l) => l.done)).toEqual([true, false]);
    expect(after?.lineIds).toEqual([pastor?.id]);

    await cook.recallKitchenDish(
      order.id,
      COCINA.id,
      gringas?.id ?? '',
      after?.lines[0]?.doneBy ?? [],
    );
    const saved = await readOrder(db, order.id);
    expect(kinds(saved, 'kitchen_recalled').at(-1)?.data).toEqual({
      station_id: COCINA.id,
      event_ids: after?.lines[0]?.doneBy,
      line_ids: [gringas?.id],
    });
    expect((await ticket())?.lines.map((l) => l.done)).toEqual([false, false]);
  });

  it('the whole ticket marked Listo, then one dish back from Listas: the other stays done', async () => {
    const { order, as, ticket, listas } = await tablet();
    const cook = as(['pos.kitchen']);
    const first = await ticket();
    await cook.markKitchenReady(order.id, COCINA.id, first?.lineIds ?? []);
    expect(await ticket()).toBeUndefined();
    const [row] = await listas();
    const pastor = row?.lines[1];
    await cook.recallKitchenDish(order.id, COCINA.id, pastor?.id ?? '', pastor?.doneBy ?? []);
    expect(await listas()).toEqual([]);
    expect((await ticket())?.lines.map((l) => [l.name, l.done])).toEqual([
      ['Gringa', true],
      ['Taco al pastor', false],
    ]);
  });

  it('a person without pos.kitchen cannot take a dish back', async () => {
    const { db, order, as, ticket } = await tablet();
    const cook = as(['pos.kitchen']);
    const first = await ticket();
    const gringas = first?.lines[0]?.id ?? '';
    await cook.markKitchenReady(order.id, COCINA.id, [gringas]);
    const doneBy = (await ticket())?.lines[0]?.doneBy ?? [];
    await expect(
      as(['pos.sell']).recallKitchenDish(order.id, COCINA.id, gringas, doneBy),
    ).rejects.toMatchObject({ code: 'kitchen_permission_missing' });
    expect(kinds(await readOrder(db, order.id), 'kitchen_recalled')).toHaveLength(0);
  });
});
