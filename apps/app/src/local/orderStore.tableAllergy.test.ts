import type { MenuItem, Order, PosStaff, Station } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { kitchenTicket, tableAllergyOf } from '@tamal/tickets';
import { SAMPLE_CONTEXT } from '@tamal/tickets/samples';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { checkedAllergies, type KitchenStaff } from '../modules/pos/order/allergy';
import { kitchenTickets } from './kitchenDocs';
import { saved } from './orderDocs';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readOrder } from './queries';
import { carriedTableAllergy } from './tableAllergyDocs';

// #1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa" is marked once
// and every dish of the table, sent before or after it and a remake too, shows it in the kitchen.

const COCINA: Station = {
  id: id(710),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const GRINGA: MenuItem = { ...PASTOR, station_id: COCINA.id, allergens: ['milk', 'gluten'] };
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};
const COOK: PosStaff = { ...ANA, id: id(302), display_name: 'Chuy', role: 'kitchen' };

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  const tables = [401, 402, 403, 404, 405, 406].map((n) => ({
    id: id(n),
    area_id: id(400),
    label: String(n - 400),
    version: 1,
  }));
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA], menu_items: [GRINGA], staff: [ANA], tables }),
  );
  let clock = Date.parse('2026-12-27T18:00:00Z');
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
  return { db, commands, now: () => clock + 1000 };
}

const KITCHEN: KitchenStaff = new Map([
  [ANA.id, true],
  [COOK.id, true],
]);
const ticketsOf = (orders: Order[], now: number) =>
  kitchenTickets(orders, [COCINA], COCINA.id, now, KITCHEN);

describe('a table allergy reaches every dish in the kitchen (#1775)', () => {
  it('is on the dish sent before it, the dish added after it and a remake', async () => {
    const { db, commands, now } = await tablet();
    const where = { orderId: null, tableId: id(401) };
    let order = await commands.addDish(where, { menuItemId: GRINGA.id });
    await commands.sendOrder(order.id);
    // Marked after the first dish went to the kitchen.
    order = await commands.markTableAllergy(order.id, { allergens: ['peanut'], other: null });
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: GRINGA.id });
    await commands.sendOrder(order.id);

    const tickets = ticketsOf(await readKitchenOrders(db, now()), now());
    expect(tickets).toHaveLength(2);
    for (const ticket of tickets) {
      expect(ticket.lines.map((l) => l.allergy)).toEqual(['Cacahuate']);
      expect(ticket.allergyLineIds).toEqual(ticket.lineIds);
      expect(ticket.tableAllergyIds).toHaveLength(1);
    }

    const sent = (await readOrder(db, order.id)) ?? order;
    const first = sent.lines?.[0];
    if (first === undefined) throw new Error('no dish');
    await commands.remakeDish(order.id, first.id, { note: 'Sin queso', reasonCode: null });
    const after = ticketsOf(await readKitchenOrders(db, now()), now());
    const remake = after.find((t) => t.remake !== null);
    expect(remake?.lines.map((l) => l.allergy)).toEqual(['Cacahuate']);
  });

  it('prints under every dish of the paper, with the banner', async () => {
    const { commands } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: id(402) },
      { menuItemId: GRINGA.id },
    );
    order = await commands.markTableAllergy(order.id, {
      allergens: ['peanut', 'shellfish'],
      other: 'Fresa',
    });
    const lines = order.lines ?? [];
    const out = ticketToText(
      composeTicket(
        kitchenTicket({
          order,
          station: COCINA,
          lines,
          addition: false,
          sentAt: '2026-12-27T12:00:00-06:00',
          context: SAMPLE_CONTEXT,
        }),
        { columns: 48, codePage: 'cp850' },
      ),
    ).join('\n');
    expect(out).toContain('!! ALERGIA !!');
    expect(out).toContain('ALERGIA: CACAHUATE, MARISCOS, FRESA');
  });

  it('a second mark adds to the first; the same mark again writes nothing', async () => {
    const { commands } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: id(403) },
      { menuItemId: GRINGA.id },
    );
    order = await commands.markTableAllergy(order.id, { allergens: ['peanut'], other: null });
    const once = (order.events ?? []).length;
    order = await commands.markTableAllergy(order.id, { allergens: ['peanut'], other: null });
    expect(order.events ?? []).toHaveLength(once);
    order = await commands.markTableAllergy(order.id, { allergens: ['egg'], other: 'kiwi' });
    expect(tableAllergyOf(order)).toMatchObject({ allergens: ['peanut', 'egg'], others: ['kiwi'] });
  });

  it('a Revisado names the marks it saw; a mark added after reads unchecked again', async () => {
    const { db, commands, now } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: id(404) },
      { menuItemId: GRINGA.id },
    );
    order = await commands.markTableAllergy(order.id, { allergens: ['peanut'], other: null });
    await commands.sendOrder(order.id);
    const [ticket] = ticketsOf(await readKitchenOrders(db, now()), now());
    if (ticket === undefined) throw new Error('no ticket');
    await commands.markAllergyChecked(
      order.id,
      COCINA.id,
      ticket.allergyLineIds,
      ticket.tableAllergyIds,
    );
    let saved = (await readOrder(db, order.id)) ?? order;
    const check = (saved.events ?? []).find((e) => e.kind === 'allergy_checked');
    expect(check?.data?.table_allergy_ids).toEqual(ticket.tableAllergyIds);
    expect([...checkedAllergies(saved, KITCHEN).keys()]).toEqual(ticket.allergyLineIds);

    await commands.markTableAllergy(order.id, { allergens: [], other: 'Mango' });
    saved = (await readOrder(db, order.id)) ?? order;
    expect(checkedAllergies(saved, KITCHEN)).toEqual(new Map());
    const [again] = ticketsOf(await readKitchenOrders(db, now()), now());
    expect(again?.allergyChecked).toBe(false);
    expect(again?.lines.map((l) => l.allergy)).toEqual(['Cacahuate, Mango']);
  });

  it('a join carries only what the bill that stays lacks, and never cuts a typed word', () => {
    const mark = (n: number, allergens: string[], note: string) =>
      ({
        id: id(980 + n),
        kind: 'table_allergy',
        at: '2026-12-27T18:00:00Z',
        by: ANA.id,
        device_id: id(900),
        note,
        data: { allergens },
      }) as never;
    const long = (c: string) => c.repeat(300);
    const source = { events: [mark(1, ['peanut', 'egg'], `${long('a')}, ${long('b')}, Fresa`)] };
    const target = { events: [mark(2, ['egg'], 'fresa')] };
    const carried = carriedTableAllergy(source, target);
    expect(carried).toEqual([
      { allergens: ['peanut'], note: long('a') },
      { allergens: [], note: long('b') },
    ]);
    expect(carriedTableAllergy(target, source)).toEqual([]);
    // Review round 2: a mark that names nothing still raises the alarm: it is carried to a bill
    // with no mark, and not again to one that has a mark.
    const bare = { events: [mark(3, [], '')] };
    expect(carriedTableAllergy(bare, { events: [] })).toEqual([{ allergens: [], note: null }]);
    expect(carriedTableAllergy(bare, target)).toEqual([]);
  });

  it('a mark this tablet wrote on a bill folded away meanwhile reaches the open bill', async () => {
    const { db, commands } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: GRINGA.id },
    );
    const other = await commands.addDish(
      { orderId: null, tableId: id(402) },
      { menuItemId: GRINGA.id },
    );
    await commands.mergeOrders(other.id, open.id);
    // The mark this tablet wrote on the other bill before it heard of the fold.
    const folded = (await readOrder(db, other.id)) ?? other;
    expect(folded.status).toBe('cancelled');
    const late = saved(folded, folded.updated_at, {}, [
      {
        id: id(995),
        kind: 'table_allergy',
        at: folded.updated_at,
        by: ANA.id,
        device_id: id(900),
        note: 'Fresa',
        data: { allergens: ['peanut'] },
      },
    ]);
    await db.batch([
      { sql: `UPDATE pos_order SET doc = ? WHERE id = ?`, params: [JSON.stringify(late), late.id] },
    ]);
    expect(await commands.rescueStrandedDishes()).toEqual([open.id]);
    const after = (await readOrder(db, open.id)) ?? open;
    expect(tableAllergyOf(after)).toMatchObject({ allergens: ['peanut'], others: ['Fresa'] });
    expect(await commands.rescueStrandedDishes()).toEqual([]);
  });

  it('joining the bill into another table carries its allergy to the one that stays', async () => {
    const { commands } = await tablet();
    let a = await commands.addDish({ orderId: null, tableId: id(405) }, { menuItemId: GRINGA.id });
    a = await commands.markTableAllergy(a.id, { allergens: ['peanut'], other: 'Fresa' });
    const b = await commands.addDish(
      { orderId: null, tableId: id(406) },
      { menuItemId: GRINGA.id },
    );
    const joined = await commands.mergeOrders(a.id, b.id);
    expect(tableAllergyOf(joined)).toMatchObject({ allergens: ['peanut'], others: ['Fresa'] });
  });
});
