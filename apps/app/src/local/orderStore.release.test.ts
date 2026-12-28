import type { Permission, Shift } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/** #1922 "liberar-mesa": the last unsent dish taken off frees the table in the same save. */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);
const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(900),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

async function tablet(guests: number | null = null) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
  );
  const order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID, guests },
    { menuItemId: PASTOR.id, qty: 1 },
  );
  return { db, order, commands, lineId: order.lines?.[0]?.id ?? '' };
}

describe('taking off the last unsent dish (#1922)', () => {
  it('frees the table: the bill is cancelled as a release, in the same save', async () => {
    const { db, order, commands, lineId } = await tablet();
    const after = await commands.removeDish(order.id, lineId, { free: true });
    expect(after.status).toBe('cancelled');
    expect(after.events?.at(-1)).toMatchObject({
      kind: 'cancelled',
      data: { cycle: 0, released: true },
    });
    const free = await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [
      TABLE_ID,
    ]);
    expect(free).toEqual([]);
    expect((await readOrder(db, order.id))?.status).toBe('cancelled');
  });

  it('keeps the table when the guests were counted on purpose', async () => {
    const { order, commands, lineId } = await tablet(2);
    const after = await commands.removeDish(order.id, lineId, { free: true });
    expect(after.status).toBe('open');
  });

  it('keeps the table when a dish was sent', async () => {
    const { db, order, commands, lineId } = await tablet();
    const more = await commands.addDish(
      { orderId: order.id, tableId: TABLE_ID },
      { menuItemId: PASTOR.id, qty: 1, note: 'Sin cebolla' },
    );
    // The second dish reached the kitchen and a manager voided it (how does not matter here):
    // no dish is left once the first goes, but something came of the bill.
    const voided = {
      at: T0,
      by: id(301),
      authorized_by: id(301),
      reason_code: 'wrong_item',
      note: null,
      was_prepared: false,
    };
    const sent = {
      ...more,
      lines: (more.lines ?? []).map((l) =>
        l.id === lineId ? l : { ...l, sent_at: T0, void: voided },
      ),
    };
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify(sent), order.id],
      },
    ]);
    const after = await commands.removeDish(order.id, lineId, { free: true });
    expect(after.status).toBe('open');
  });

  it('keeps the table when a payment was ever taken, even reversed', async () => {
    const { db, order, commands, lineId } = await tablet();
    // A payment taken and taken back (a manager's act); here only its trace matters.
    const reversed = {
      ...order,
      payments: [
        {
          id: id(800),
          check_id: order.checks[0]?.id ?? '',
          shift_id: SHIFT.id,
          method: 'cash',
          amount: 500,
          tip: 0,
          created_at: T0,
          created_by: ANA.id,
          device_id: id(900),
          reversal: {
            at: T0,
            by: id(301),
            authorized_by: id(301),
            reason_code: 'wrong_method',
            note: null,
          },
        },
      ],
    };
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify(reversed), order.id],
      },
    ]);
    const after = await commands.removeDish(order.id, lineId, { free: true });
    expect(after.status).toBe('open');
  });

  it('without `free`, the table stays open as before (the 5 s Deshacer of an added dish)', async () => {
    const { order, commands, lineId } = await tablet();
    const after = await commands.removeDish(order.id, lineId);
    expect(after.status).toBe('open');
  });
});

describe('"Liberar mesa" on the table\'s menu (#1922)', () => {
  it('frees an empty open table, guests counted or not', async () => {
    const { order, commands, lineId } = await tablet(2);
    const emptied = await commands.removeDish(order.id, lineId, { free: true });
    expect(emptied.status).toBe('open');
    const released = await commands.releaseTable(order.id);
    expect(released.status).toBe('cancelled');
    expect(released.events?.at(-1)?.data).toMatchObject({ released: true });
  });

  it('is refused while a dish is on the bill', async () => {
    const { order, commands } = await tablet();
    await expect(commands.releaseTable(order.id)).rejects.toMatchObject({
      code: 'table_not_empty',
    });
  });
});
