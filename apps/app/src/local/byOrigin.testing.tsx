import type { Order, Permission } from '@tamal/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { SplitSheet } from '../modules/pos/order/SplitSheet';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, GRINGA, id, PASTOR, shiftOf, snapshotOf } from './fixtures.testing';
import { lineOrigins, type Origins } from './lineOrigins';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';
import { readJoinedBills } from './useJoinedBills';

/**
 * #1621, #1625: a tablet on a real local database with Mesas 1, 2 and 3, a taco ($25.00) and a
 * gringa ($65.00), and a fixed clock (each command a second after the one before), for the tests
 * of "Por mesa de origen".
 */
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay'];

export async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      menu_items: [PASTOR, GRINGA],
      staff: [ANA],
      tables: [
        { id: id(401), area_id: id(400), label: '1', version: 1 },
        { id: id(402), area_id: id(400), label: '2', version: 1 },
        { id: id(403), area_id: id(400), label: '3', version: 1 },
      ],
      open_orders: [],
      open_shifts: [shiftOf(700)],
    }),
  );
  let clock = Date.parse('2026-12-26T15:50:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions: PERMISSIONS },
    () => (clock += 1000),
    () => driver,
  );
  const open = (tableId: string, menuItemId: string, qty: number) =>
    commands.addDish({ orderId: null, tableId }, { menuItemId, qty });
  const add = (orderId: string, tableId: string, menuItemId: string) =>
    commands.addDish({ orderId, tableId }, { menuItemId, qty: 1 });
  const read = async (orderId: string): Promise<Order> => {
    const found = await readOrder(db, orderId);
    if (found === null) throw new Error('the order is not on the tablet');
    return found;
  };
  const originsOf = async (order: Order) => lineOrigins(order, await readJoinedBills(db, order));
  // Mesa 1 (1 taco, $25.00) and Mesa 2 (2 gringas, $130.00), Mesa 2 joined into Mesa 1.
  const birthday = async () => {
    const mesa1 = await open(id(401), PASTOR.id, 1);
    const mesa2 = await open(id(402), GRINGA.id, 2);
    await commands.mergeOrders(mesa2.id, mesa1.id);
    return mesa1.id;
  };
  return { commands, open, add, read, originsOf, birthday };
}

/** Dividir cuenta as it first renders for the order. */
export const sheet = (order: Order, origins: Origins) =>
  renderToStaticMarkup(
    <SplitSheet
      order={order}
      origins={origins}
      onByOrigin={() => Promise.resolve()}
      onEqual={() => Promise.resolve()}
      onByItem={() => Promise.resolve()}
      onBySeat={() => Promise.resolve()}
      onSingle={() => Promise.resolve()}
      onClose={() => undefined}
    />,
  );

export const live = (order: Order) => (order.lines ?? []).filter((line) => line.void == null);

export const totalsOf = (order: Order) =>
  [...order.checks].sort((a, b) => a.seq - b.seq).map((check) => check.totals.total);
