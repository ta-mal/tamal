import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// What happened to a ticket is on the order's trail (#727, contract 5.6): a ticket that did not
// come out leaves `print_failed`, a copy on request leaves `reprinted` and never opens the drawer.

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);
const COCINA: Station = {
  id: id(750),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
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
const TACO = { ...PASTOR, station_id: COCINA.id };

function printer(answer: PrintOutcome = { ok: true }) {
  const jobs: PrintJob[] = [];
  const state = { answer };
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(state.answer);
    },
  };
  return { jobs, driver, state };
}

async function tablet(driver: PrintDriver, permissions: Permission[] = WHO.permissions) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ open_shifts: [SHIFT], staff: [ANA], stations: [COCINA], menu_items: [TACO] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const make = (who: typeof WHO) =>
    createOrderCommands(
      () => Promise.resolve(db),
      who,
      () => (clock += 1000),
      () => driver,
    );
  const commands = make(WHO);
  const order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: TACO.id, qty: 2 },
  );
  return { db, commands, order, as: make({ ...WHO, permissions }), make };
}

const cash = (order: { checks: { id: string }[] }, amount: number) => ({
  checkId: order.checks[0]?.id ?? '',
  method: 'cash' as const,
  amount,
  tip: 0,
  tendered: amount,
  change: 0,
});

const trail = async (db: Awaited<ReturnType<typeof tablet>>['db'], orderId: string) =>
  (await readOrder(db, orderId))?.events ?? [];

describe('print_failed on the order trail', () => {
  it('a bill that did not come out is recorded with its reason', async () => {
    const { driver } = printer({ ok: false, reason: 'paper_out' });
    const { db, commands, order } = await tablet(driver);
    expect(await commands.printBill(order.id)).toEqual({ ok: false, reason: 'paper_out' });
    const failed = (await trail(db, order.id)).filter((e) => e.kind === 'print_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toEqual({ ticket: 'precheck', reason: 'paper_out' });
    expect((await readOrder(db, order.id))?.status).toBe('open');
  });

  it('a receipt that did not come out is recorded and the order stays closed', async () => {
    const { driver } = printer({ ok: false, reason: 'offline' });
    const { db, commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    await commands.printReceipt(order.id);
    const events = await trail(db, order.id);
    const failed = events.filter((e) => e.kind === 'print_failed');
    expect(failed).toHaveLength(2);
    expect(failed[0]?.data).toEqual({ ticket: 'receipt', reason: 'offline' });
    expect(new Set(failed.map((e) => e.id)).size).toBe(2);
    expect(events.map((e) => e.kind)).not.toContain('receipt_printed');
    expect((await readOrder(db, order.id))?.status).toBe('closed');
  });

  it('a kitchen ticket that did not come out says which station and which lines', async () => {
    const { driver } = printer({ ok: false, reason: 'cover_open' });
    const { db, commands, order } = await tablet(driver);
    const result = await commands.sendOrder(order.id);
    expect(result.unprinted).toHaveLength(1);
    const after = await readOrder(db, order.id);
    const failed = after?.events?.filter((e) => e.kind === 'print_failed') ?? [];
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toEqual({
      ticket: 'kitchen',
      station_id: COCINA.id,
      line_ids: (after?.lines ?? []).map((line) => line.id),
      reason: 'cover_open',
      sent_anyway: true,
    });
    // ERMO 2026-12-19 (#1130): sent anyway; the print_failed above says no ticket came out.
    expect(after?.lines?.[0]?.sent_at).not.toBeNull();
  });

  it('a tablet with no printer records nothing: no printer was tried', async () => {
    const { driver } = printer({ ok: false, reason: 'no_printer' });
    const { db, commands, order } = await tablet(driver);
    await commands.printBill(order.id);
    await commands.sendOrder(order.id);
    expect((await trail(db, order.id)).map((e) => e.kind)).not.toContain('print_failed');
  });
});

describe('the bill shown on screen (#1131)', () => {
  it('records the bill as asked with no paper: precheck_printed on_screen, no other effect', async () => {
    const { driver } = printer({ ok: false, reason: 'no_printer' });
    const { db, commands, order } = await tablet(driver);
    await commands.billShown(order.id);
    const events = (await trail(db, order.id)).filter((e) => e.kind === 'precheck_printed');
    expect(events).toHaveLength(1);
    // TM-2303: and what it came to, so a later change to the total is seen.
    expect(events[0]?.data).toEqual({
      ticket: 'precheck',
      on_screen: true,
      total: order.totals.total,
    });
    expect((await readOrder(db, order.id))?.status).toBe('open');
  });

  it('refuses a person who may not sell, and a closed order records nothing', async () => {
    const { driver } = printer();
    const none = await tablet(driver, []);
    await expect(none.as.billShown(none.order.id)).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
    const { db, commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.billShown(order.id);
    expect((await trail(db, order.id)).map((e) => e.kind)).not.toContain('precheck_printed');
  });
});

describe('the drawer and a waiter cash at the table (#1449)', () => {
  it('does not open the drawer for cash a waiter keeps to hand over', async () => {
    const { jobs, driver } = printer();
    const { commands, order, make } = await tablet(driver);
    await make({ ...WHO, collectsAtTable: true } as typeof WHO).pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    expect(jobs[0]?.ticket.openDrawer).toBeFalsy();
  });
});

describe('reprinting the receipt of a closed order', () => {
  it('prints a copy, records reprinted and never opens the drawer', async () => {
    const { jobs, driver } = printer();
    const { db, commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    expect(jobs[0]?.ticket.openDrawer).toBe(true);
    expect(await commands.reprintReceipt(order.id)).toEqual({ ok: true });
    expect(jobs[1]?.document).toBe('receipt');
    expect(jobs[1]?.ticket.openDrawer).toBeUndefined();
    const kinds = (await trail(db, order.id)).map((e) => e.kind);
    expect(kinds.filter((k) => k === 'reprinted')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'receipt_printed')).toHaveLength(1);
  });

  it('does not open the drawer even when the first receipt never came out', async () => {
    const { jobs, driver, state } = printer({ ok: false, reason: 'offline' });
    const { commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    state.answer = { ok: true };
    expect(await commands.reprintReceipt(order.id)).toEqual({ ok: true });
    expect(jobs.at(-1)?.ticket.openDrawer).toBeUndefined();
  });

  it('a copy that fails is recorded as print_failed', async () => {
    const { driver, state } = printer();
    const { db, commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    state.answer = { ok: false, reason: 'timeout' };
    expect(await commands.reprintReceipt(order.id)).toEqual({ ok: false, reason: 'timeout' });
    const failed = (await trail(db, order.id)).filter((e) => e.kind === 'print_failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toEqual({ ticket: 'receipt', reason: 'timeout' });
  });

  it('needs pos.pay and a closed order', async () => {
    const { driver } = printer();
    const { commands, order, as } = await tablet(driver, ['pos.sell']);
    await expect(commands.reprintReceipt(order.id)).rejects.toMatchObject({
      code: 'order_not_closed',
    });
    await commands.pay(order.id, cash(order, 5000));
    await expect(as.reprintReceipt(order.id)).rejects.toMatchObject({
      code: 'pay_permission_missing',
    });
  });

  // #803: a driver that skips job ids it already saw (#167) must not skip a copy.
  it('a copy asked while the first receipt never printed is its own job, and still no drawer', async () => {
    const { jobs, driver, state } = printer({ ok: false, reason: 'offline' });
    const { commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    state.answer = { ok: true };
    expect(await commands.reprintReceipt(order.id)).toEqual({ ok: true });
    const [first, copy] = jobs;
    expect(copy?.id).not.toBe(first?.id);
    expect(copy?.ticket.openDrawer).toBeUndefined();
    // The same copy tried again after a failure is one job, so a late answer can be told.
    state.answer = { ok: false, reason: 'offline' };
    await commands.reprintReceipt(order.id);
    await commands.reprintReceipt(order.id);
    expect(jobs.at(-1)?.id).toBe(jobs.at(-2)?.id);
  });
});
