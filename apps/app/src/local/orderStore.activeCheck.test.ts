import type { Order, Permission, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1737 (proposed, recommended default, waiter loop r34) "cuenta-activa": a table of four split
 * by dish into the left side (Cuenta 1: seats 1 and 2) and the right side (Cuenta 2: seats 3 and
 * 4). A dish added with Cuenta 2 current goes on Cuenta 2; "Pasar a" moves a dish already added
 * as the line's check fact; a dish on a check with a payment standing never moves.
 */
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};

const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(901),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

// "Repetir" copies a sent round: the round goes to Cocina, with no printer on the device.
const COCINA: Station = {
  id: id(710),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};

// Seat by seat: $25.00, $65.00, $25.00, $65.00.
const DISHES = [PASTOR, GRINGA, PASTOR, GRINGA];

async function twoSides() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT], stations: [COCINA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => NO_PRINTER,
  );
  let order: Order | null = null;
  for (const [i, dish] of DISHES.entries()) {
    order = await commands.addDish(
      { orderId: order?.id ?? null, tableId: id(401) },
      { menuItemId: dish.id, seat: i + 1 },
    );
  }
  if (order === null) throw new Error('no order');
  const placement = Object.fromEntries(
    (order.lines ?? []).map((line) => [line.id, (line.seat ?? 1) <= 2 ? 1 : 2]),
  );
  const split = await commands.splitByItem(order.id, 2, placement);
  return { db, commands, split };
}

const bySeq = (order: Order) => [...order.checks].sort((a, b) => a.seq - b.seq);
const totals = (order: Order) => bySeq(order).map((c) => c.totals.total);
const newest = (order: Order) => (order.lines ?? []).at(-1);

describe('the current check after a split by dish (#1737)', () => {
  it('puts a dish added with Cuenta 2 current on Cuenta 2', async () => {
    const { commands, split } = await twoSides();
    const two = bySeq(split)[1]?.id ?? '';
    const after = await commands.addDish(
      { orderId: split.id, tableId: id(401) },
      { menuItemId: PASTOR.id, checkId: two },
    );
    expect(newest(after)?.check_id).toBe(two);
    expect(totals(after)).toEqual([9000, 11500]);
    expect(after.totals.total).toBe(20500);
  });

  it('keeps Cuenta 1 for a dish added with no current check, as before', async () => {
    const { commands, split } = await twoSides();
    const after = await commands.addDish(
      { orderId: split.id, tableId: id(401) },
      { menuItemId: PASTOR.id },
    );
    expect(newest(after)?.check_id).toBe(bySeq(split)[0]?.id);
  });

  it('never makes a check with a payment standing current: the dish goes to the first open one', async () => {
    const { commands, split } = await twoSides();
    const [one, two] = bySeq(split);
    const paid = await commands.pay(split.id, {
      checkId: two?.id ?? '',
      method: 'card',
      amount: 1000,
      tip: 0,
    });
    const after = await commands.addDish(
      { orderId: paid.id, tableId: id(401) },
      { menuItemId: PASTOR.id, checkId: two?.id ?? '' },
    );
    expect(newest(after)?.check_id).toBe(one?.id);
  });

  it('moves a dish with Pasar a as its check fact, and the totals still add up', async () => {
    const { db, commands, split } = await twoSides();
    const two = bySeq(split)[1]?.id ?? '';
    const seatTwo = (split.lines ?? []).find((line) => line.seat === 2);
    const before = seatTwo?.changed_at?.check ?? null;
    const moved = await commands.moveLine(split.id, seatTwo?.id ?? '', two);
    const line = (moved.lines ?? []).find((each) => each.id === seatTwo?.id);
    expect(line?.check_id).toBe(two);
    expect(line?.share_check_ids ?? []).toEqual([]);
    expect(line?.changed_at?.check).not.toBe(before);
    expect(totals(moved)).toEqual([2500, 15500]);
    expect(moved.totals.total).toBe(18000);
    // Nothing else of the split changes: the same checks, the same split clock.
    expect(moved.checks.map((c) => c.id)).toEqual(split.checks.map((c) => c.id));
    expect(moved.changed_at?.split).toBe(split.changed_at?.split);
    expect(moved.events?.at(-1)?.kind).toBe('split_changed');
    expect(moved.events?.at(-1)?.data).toMatchObject({ moved: [seatTwo?.id], to: 2 });
    const saved = await readOrder(db, split.id);
    expect(saved && totals(saved)).toEqual([2500, 15500]);
  });

  it('never moves a dish on a check with a payment standing', async () => {
    const { commands, split } = await twoSides();
    const [one, two] = bySeq(split);
    const paid = await commands.pay(split.id, {
      checkId: one?.id ?? '',
      method: 'card',
      amount: 1000,
      tip: 0,
    });
    const seatOne = (paid.lines ?? []).find((line) => line.seat === 1);
    await expect(
      commands.moveLine(paid.id, seatOne?.id ?? '', two?.id ?? ''),
    ).rejects.toMatchObject({ code: 'move_line_paid' });
    const seatThree = (paid.lines ?? []).find((line) => line.seat === 3);
    await expect(
      commands.moveLine(paid.id, seatThree?.id ?? '', one?.id ?? ''),
    ).rejects.toMatchObject({ code: 'move_check_paid' });
  });

  it('puts a repeated round on the current check too (Repetir)', async () => {
    const { db, commands, split } = await twoSides();
    await commands.sendOrder(split.id);
    const sent = (await readOrder(db, split.id)) ?? split;
    const two = bySeq(sent)[1]?.id ?? '';
    const seatOne = (sent.lines ?? []).find((line) => line.seat === 1);
    const done = await commands.repeatRound(sent.id, [seatOne?.id ?? ''], two);
    expect(done.added).toHaveLength(1);
    const copy = (done.order.lines ?? []).find((line) => line.id === done.added[0]);
    expect(copy?.check_id).toBe(two);
    expect(totals(done.order)).toEqual([9000, 11500]);
  });
});
