import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { onHold, waitingLines } from './lineHold';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1714 (proposed, recommended default "en-espera"): a dish held back is saved with the order
 * (`held`, clock `changed_at.hold`), so a screen opened again, on this tablet or after a restart,
 * reads it held; a plain send never takes it; changing it keeps the hold; the same dish tapped
 * again does not join a held line.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell'] as Permission[],
};
const TABLE_ID = id(401);
const ok: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  const cocina: Station = {
    id: id(700),
    name: 'Cocina',
    kind: 'kitchen',
    location_id: LOCATION_ID,
    version: 1,
  };
  await applySnapshot(
    db,
    snapshotOf({ stations: [cocina], menu_items: [PASTOR, AGUA], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => ok,
  );
  return { db, commands };
}

async function tableWithTwo() {
  const t = await tablet();
  const first = await t.commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: AGUA.id },
  );
  const order = await t.commands.addDish(
    { orderId: first.id, tableId: TABLE_ID },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const main = (order.lines ?? []).find((l) => l.menu_item_id === PASTOR.id);
  if (main === undefined) throw new Error('no main');
  return { ...t, order, main };
}

describe('a dish held back stays held (#1714)', () => {
  it('is saved with the order, with its clock, and read back held', async () => {
    const { db, commands, order, main } = await tableWithTwo();
    const after = await commands.holdDishes(order.id, [main.id], true);
    const held = (after.lines ?? []).find((l) => l.id === main.id);
    expect(held?.held).toBe(true);
    expect(held?.changed_at?.hold).toEqual(expect.any(String));
    const reread = await readOrder(db, order.id);
    expect(reread === null ? [] : waitingLines(reread).map((l) => l.id)).toEqual([main.id]);
  });

  it('a plain send leaves it unsent; "Enviar en espera" sends it', async () => {
    const { db, commands, order, main } = await tableWithTwo();
    await commands.holdDishes(order.id, [main.id], true);
    await commands.sendOrder(order.id, undefined, undefined, 'ready');
    let now = await readOrder(db, order.id);
    const drink = (now?.lines ?? []).find((l) => l.menu_item_id === AGUA.id);
    expect(drink?.sent_at).not.toBeNull();
    expect(now === null ? [] : waitingLines(now).map((l) => l.id)).toEqual([main.id]);
    await commands.sendOrder(order.id, undefined, undefined, 'waiting');
    now = await readOrder(db, order.id);
    expect((now?.lines ?? []).find((l) => l.id === main.id)?.sent_at).not.toBeNull();
    expect(now === null ? [] : waitingLines(now)).toEqual([]);
  });

  it('"all" (a bill paid and closed, "Enviar y cobrar") sends the held dish too', async () => {
    const { db, commands, order, main } = await tableWithTwo();
    await commands.holdDishes(order.id, [main.id], true);
    await commands.sendOrder(order.id, undefined, undefined, 'all');
    const now = await readOrder(db, order.id);
    expect((now?.lines ?? []).every((l) => l.sent_at != null)).toBe(true);
    expect(now === null ? [''] : waitingLines(now)).toEqual([]);
  });

  it('a closed bill never sends a held dish, even when asked for "all" (#2170)', async () => {
    const { db, commands, order, main } = await tableWithTwo();
    const held = await commands.holdDishes(order.id, [main.id], true);
    // Another tablet charged and closed the bill: this one only has its copy, closed.
    const closed = { ...held, status: 'closed' as const, closed_at: '2026-12-13T18:30:00.000Z' };
    await db.batch([
      {
        sql: `UPDATE pos_order SET status = ?, doc = ? WHERE id = ?`,
        params: ['closed', JSON.stringify(closed), order.id],
      },
    ]);
    await commands.sendOrder(order.id, undefined, undefined, 'all');
    const now = await readOrder(db, order.id);
    const lines = now?.lines ?? [];
    expect(lines.find((l) => l.menu_item_id === AGUA.id)?.sent_at).not.toBeNull();
    expect(lines.find((l) => l.id === main.id)?.sent_at).toBeNull();
  });

  it('lets it go with a later clock', async () => {
    const { commands, order, main } = await tableWithTwo();
    const on = await commands.holdDishes(order.id, [main.id], true);
    const off = await commands.holdDishes(order.id, [main.id], false);
    const before = (on.lines ?? []).find((l) => l.id === main.id)?.changed_at?.hold ?? '';
    const line = (off.lines ?? []).find((l) => l.id === main.id);
    expect(line?.held).toBe(false);
    expect(Date.parse(line?.changed_at?.hold ?? '')).toBeGreaterThan(Date.parse(before));
  });

  it('a held dish changed (another count) stays held', async () => {
    const { commands, order, main } = await tableWithTwo();
    await commands.holdDishes(order.id, [main.id], true);
    const after = await commands.replaceDish(order.id, main.id, {
      menuItemId: PASTOR.id,
      qty: 3,
    });
    const live = (after.lines ?? []).filter((l) => l.menu_item_id === PASTOR.id && onHold(l));
    expect(live.map((l) => l.qty)).toEqual(['3']);
  });

  it('the same dish tapped again is a line of its own, not on hold', async () => {
    const { commands, order, main } = await tableWithTwo();
    await commands.holdDishes(order.id, [main.id], true);
    const after = await commands.addDish(
      { orderId: order.id, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
      { merge: true },
    );
    const tacos = (after.lines ?? []).filter(
      (l) => l.menu_item_id === PASTOR.id && l.void == null && l.superseded_by == null,
    );
    expect(tacos.map((l) => [l.qty, onHold(l)])).toEqual([
      ['2', true],
      ['1', false],
    ]);
  });
});
