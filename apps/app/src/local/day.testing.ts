import {
  type Area,
  centavos,
  decimal,
  type MenuCategory,
  type MenuItem,
  type ModifierGroup,
  type Order,
  type PosSnapshot,
  type Table,
} from '@tamal/api-client';
import { GROUPS, id, LOCATION, snapshotOf, STAFF } from './fixtures.testing';
import type { LocalStore } from './index';

/**
 * A day of service, for the measurements: the menu of a real restaurant in size (150 dishes,
 * 12 categories, 60 tables) and what a busy day leaves on a device (400 orders with 3,000
 * lines, most of them paid and closed, 30 still open). Every order is made with the write
 * layer, so the documents are the ones the app really stores.
 */

export const DAY = { items: 150, categories: 12, tables: 60, orders: 400, lines: 3000, open: 30 };

export function bigSnapshot(): PosSnapshot {
  const categories: MenuCategory[] = Array.from({ length: DAY.categories }, (_, n) => ({
    id: id(21, n),
    name: `Categoría ${String(n + 1).padStart(2, '0')}`,
    sort_order: n,
    version: 1,
  }));
  const groups: ModifierGroup[] = GROUPS;
  const items: MenuItem[] = Array.from({ length: DAY.items }, (_, n) => ({
    id: id(22, n),
    category_id: id(21, n % DAY.categories),
    kind: n % 4 === 0 ? 'drink' : 'dish',
    name: `Platillo ${String(n + 1).padStart(3, '0')} con nombre de carta`,
    short_name: `P${n + 1}`,
    price: centavos(2500 + (n % 40) * 250),
    tax_rate: decimal('0.16'),
    station_id: id(6, 9),
    sort_order: n,
    // One dish in three asks for optional extras (never required: every dish can be tapped).
    ...(n % 3 === 0 ? { modifier_group_ids: [id(4, 2)] } : {}),
    version: 1,
  }));
  const areas: Area[] = [0, 1, 2].map((n) => ({
    id: id(23, n),
    location_id: LOCATION.id,
    name: ['Salón', 'Terraza', 'Barra'][n] ?? 'Salón',
    sort_order: n,
    version: 1,
  }));
  const tables: Table[] = Array.from({ length: DAY.tables }, (_, n) => ({
    id: id(24, n),
    area_id: id(23, n % 3),
    label: `Mesa ${n + 1}`,
    seats: 4,
    sort_order: n,
    version: 1,
  }));
  return snapshotOf({
    menu_categories: categories,
    menu_items: items,
    modifier_groups: groups,
    areas,
    tables,
  });
}

/**
 * Sells the day on `local` (a device that already took `bigSnapshot()` and is paired), on a
 * clock that moves from `startMs`. Gives back every order as it ended.
 */
export async function sellTheDay(
  local: LocalStore,
  clock: { now: number },
  startMs: number,
): Promise<Order[]> {
  clock.now = startMs;
  const [waiter, cashier] = STAFF;
  const pos = local.actingAs(waiter);
  const till = local.actingAs(cashier);
  await till.openShift({ openingFloat: centavos(200000) });
  const orders: Order[] = [];
  let lines = 0;
  for (let n = 0; n < DAY.orders; n += 1) {
    const stillOpen = n >= DAY.orders - DAY.open;
    clock.now += 60_000;
    let order = await pos.openOrder({
      channel: n % 5 === 0 ? 'takeout' : 'dine_in',
      tableId: n % 5 === 0 ? null : id(24, n % DAY.tables),
      guests: 2 + (n % 4),
    });
    // 3,000 lines over 400 orders: seven or eight each.
    const wanted = Math.round(((n + 1) * DAY.lines) / DAY.orders) - lines;
    for (let line = 0; line < wanted; line += 1) {
      clock.now += 1500;
      const item = (n * 7 + line * 13) % DAY.items;
      order = await pos.addLine(order.id, {
        menuItemId: id(22, item),
        ...(item % 3 === 0 && line % 2 === 0 ? { options: [{ optionId: id(5, 3) }] } : {}),
        ...(line % 6 === 5 ? { note: 'sin cebolla' } : {}),
      });
    }
    lines += wanted;
    clock.now += 1000;
    order = await pos.sendLines(order.id);
    if (!stillOpen) {
      clock.now += 30_000;
      order = await till.addPayment(order.id, {
        method: n % 3 === 0 ? 'cash' : 'card',
        amount: order.totals.due,
        tip: centavos(n % 2 === 0 ? 1000 : 0),
      });
      order = await till.closeOrder(order.id);
    }
    orders.push(order);
  }
  return orders;
}
