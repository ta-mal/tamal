import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { closedOnDevice } from './orderDocs';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);

const COCINA: Station = {
  id: id(700 + 50),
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

async function tablet(driver: PrintDriver) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT], staff: [ANA], stations: [COCINA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  const order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  return { db, commands, order };
}

const cash = (order: { checks: { id: string }[] }, amount: number, tip = 0) => ({
  checkId: order.checks[0]?.id ?? '',
  method: 'cash' as const,
  amount,
  tip,
  tendered: amount + tip,
});

describe('closing a check', () => {
  it('keeps the order open while something is still due', async () => {
    const { commands, order } = await tablet(printer().driver);
    const part = await commands.pay(order.id, cash(order, 2000));
    expect(part.status).toBe('open');
    expect(part.closed_at ?? null).toBeNull();
    expect(part.events?.some((e) => e.kind === 'closed')).toBe(false);
  });

  it('closes in the same step as the payment that settles it, and queues it to push', async () => {
    const { db, commands, order } = await tablet(printer().driver);
    await commands.pay(order.id, cash(order, 2000));
    const done = await commands.pay(order.id, cash(order, 3000, 500));
    expect(done.totals.due).toBe(0);
    expect(done.status).toBe('closed');
    expect(done.closed_at).toBe(done.payments?.at(-1)?.created_at);
    const closed = done.events?.filter((e) => e.kind === 'closed') ?? [];
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ by: ANA.id, device_id: WHO.deviceId });
    const stored = await db.query(`SELECT status, table_id FROM pos_order WHERE id = ?`, [
      order.id,
    ]);
    expect(stored).toEqual([{ status: 'closed', table_id: TABLE_ID }]);
    // dish (1), first payment (2), second payment and close together (3)
    expect(await db.query(`SELECT rev FROM order_pending`)).toEqual([{ rev: 3 }]);
  });

  it('frees the table: no open order is left on it', async () => {
    const { db, commands, order } = await tablet(printer().driver);
    await commands.pay(order.id, cash(order, 5000));
    expect(
      await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [TABLE_ID]),
    ).toEqual([]);
    // A new dish on that table opens a new order, never one on the closed check.
    const next = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id },
    );
    expect(next.id).not.toBe(order.id);
  });

  it('knows which tablet made the close, so a close that arrived by sync is not printed again', async () => {
    const { driver } = printer();
    const { db, commands, order } = await tablet(driver);
    expect(closedOnDevice((await readOrder(db, order.id)) ?? order, WHO.deviceId)).toBe(false);
    await commands.pay(order.id, cash(order, 5000));
    const closed = (await readOrder(db, order.id)) ?? order;
    expect(closedOnDevice(closed, WHO.deviceId)).toBe(true);
    expect(closedOnDevice(closed, id(950))).toBe(false);
    expect(closedOnDevice(closed, undefined)).toBe(false);
  });

  it('looks only at the latest close: after A closes, A reopens and B closes again, A did not close it (#727)', async () => {
    const { db, commands, order } = await tablet(printer().driver);
    await commands.pay(order.id, cash(order, 5000));
    const closed = (await readOrder(db, order.id)) ?? order;
    const first = (closed.events ?? []).find((e) => e.kind === 'closed');
    if (first === undefined) throw new Error('The close left no event.');
    const reopened = {
      ...first,
      id: id(960),
      kind: 'reopened' as const,
      at: '2026-12-13T19:00:00Z',
    };
    const again = {
      ...first,
      id: id(961),
      // 20:30 UTC written with an offset: as text it sorts before the first close.
      at: '2026-12-13T14:30:00-06:00',
      device_id: id(950),
    };
    // The events arrive in any order: the latest by time decides, never the list's last.
    for (const events of [
      [...(closed.events ?? []), reopened, again],
      [again, reopened, ...(closed.events ?? [])],
    ]) {
      const now = { ...closed, events };
      expect(closedOnDevice(now, WHO.deviceId)).toBe(false);
      expect(closedOnDevice(now, id(950))).toBe(true);
    }
  });

  it('refuses a change to a closed check', async () => {
    const { commands, order } = await tablet(printer().driver);
    await commands.pay(order.id, cash(order, 5000));
    await expect(
      commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: PASTOR.id }),
    ).rejects.toMatchObject({ code: 'order_not_open' });
    await expect(commands.pay(order.id, cash(order, 100))).rejects.toMatchObject({
      code: 'order_not_open',
    });
  });
});

describe('a check paid in a way that leaves nothing due', () => {
  it('closes when a dish nobody sent is taken off after a part payment', async () => {
    const { commands, order } = await tablet(printer().driver);
    // The first dish (2 x 25.00) is paid for; the second is unsent and still owed.
    const two = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: PASTOR.id },
    );
    const extra = (two.lines ?? []).at(-1);
    expect(two.totals.total).toBe(7500);
    const part = await commands.pay(order.id, cash(order, 5000));
    expect(part.status).toBe('open');
    const left = await commands.removeDish(order.id, extra?.id ?? '');
    expect(left.totals.due).toBeLessThanOrEqual(0);
    expect(left.status).toBe('closed');
    expect(left.events?.filter((e) => e.kind === 'closed')).toHaveLength(1);
  });

  it('still sends to the kitchen what a closed check had not sent yet', async () => {
    const { jobs, driver } = printer();
    const { db, commands, order } = await tablet(driver);
    const done = await commands.pay(order.id, cash(order, 5000));
    expect(done.status).toBe('closed');
    const result = await commands.sendOrder(order.id);
    expect(result.sent).toHaveLength(1);
    expect(jobs.filter((j) => j.document === undefined)).toHaveLength(1);
    const after = await readOrder(db, order.id);
    expect(after?.status).toBe('closed');
    expect((after?.lines ?? []).every((line) => line.sent_at != null)).toBe(true);
    // Nothing left to send: no printer is asked, and it needs no station to say so.
    expect(await commands.sendOrder(order.id)).toEqual({
      sent: [],
      failed: [],
      unprinted: [],
    });
    expect(jobs.filter((j) => j.document === undefined)).toHaveLength(1);
  });
});

describe('printing the bill', () => {
  it('prints the Cuenta, records it and leaves the order open and payable', async () => {
    const { jobs, driver } = printer();
    const { db, commands, order } = await tablet(driver);
    const result = await commands.printBill(order.id);
    expect(result).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ document: 'bill' });
    expect(jobs[0]?.ticket.title).toMatch(/^Cuenta /);
    const after = await readOrder(db, order.id);
    expect(after?.status).toBe('open');
    expect(after?.events?.filter((e) => e.kind === 'precheck_printed')).toHaveLength(1);
    await commands.pay(order.id, cash(order, 5000));
  });

  it('says why a bill did not come out and records only that it failed', async () => {
    const { driver } = printer({ ok: false, reason: 'paper_out' });
    const { db, commands, order } = await tablet(driver);
    expect(await commands.printBill(order.id)).toEqual({ ok: false, reason: 'paper_out' });
    const kinds = (await readOrder(db, order.id))?.events?.map((e) => e.kind) ?? [];
    expect(kinds).not.toContain('precheck_printed');
    expect(kinds).toContain('print_failed');
  });

  it('does not print the bill of a closed order', async () => {
    const { commands, order } = await tablet(printer().driver);
    await commands.pay(order.id, cash(order, 5000));
    await expect(commands.printBill(order.id)).rejects.toMatchObject({ code: 'order_not_open' });
  });
});

describe('printing the receipt', () => {
  it('prints it with the payments and records receipt_printed', async () => {
    const { jobs, driver } = printer();
    const { db, commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000, 500));
    expect(await commands.printReceipt(order.id)).toEqual({ ok: true });
    expect(jobs[0]).toMatchObject({ document: 'receipt' });
    expect(jobs[0]?.ticket.title).toMatch(/^Ticket /);
    const kinds = (await readOrder(db, order.id))?.events?.map((e) => e.kind) ?? [];
    expect(kinds.filter((k) => k === 'receipt_printed')).toHaveLength(1);
    // A second copy on request is a reprint, not a second first receipt.
    expect(await commands.printReceipt(order.id)).toEqual({ ok: true });
    const after = (await readOrder(db, order.id))?.events?.map((e) => e.kind) ?? [];
    expect(after.filter((k) => k === 'receipt_printed')).toHaveLength(1);
    expect(after.filter((k) => k === 'reprinted')).toHaveLength(1);
  });

  it('a printer that fails never undoes the close, and a retry prints it', async () => {
    const { driver, state } = printer({ ok: false, reason: 'offline' });
    const { db, commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    expect(await commands.printReceipt(order.id)).toEqual({ ok: false, reason: 'offline' });
    const failed = await readOrder(db, order.id);
    expect(failed?.status).toBe('closed');
    expect(failed?.events?.map((e) => e.kind)).not.toContain('receipt_printed');
    state.answer = { ok: true };
    expect(await commands.printReceipt(order.id)).toEqual({ ok: true });
    expect((await readOrder(db, order.id))?.events?.map((e) => e.kind)).toContain(
      'receipt_printed',
    );
  });

  it('a retry keeps the job id even when another event was saved in between', async () => {
    const { jobs, driver, state } = printer({ ok: false, reason: 'offline' });
    const { commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    state.answer = { ok: true };
    await commands.sendOrder(order.id);
    await commands.printReceipt(order.id);
    const receipts = jobs.filter((j) => j.document === 'receipt');
    expect(receipts).toHaveLength(2);
    expect(receipts[1]?.id).toBe(receipts[0]?.id);
  });

  it('refuses a receipt for an order that is not closed', async () => {
    const { commands, order } = await tablet(printer().driver);
    await expect(commands.printReceipt(order.id)).rejects.toMatchObject({
      code: 'order_not_closed',
    });
  });

  it('opens the cash drawer only when cash was taken', async () => {
    const withCash = printer();
    const a = await tablet(withCash.driver);
    await a.commands.pay(a.order.id, cash(a.order, 5000));
    await a.commands.printReceipt(a.order.id);
    expect(withCash.jobs[0]?.ticket.openDrawer).toBe(true);

    // A copy never opens the drawer again, and a reprint says which ticket it is (5.6).
    await a.commands.printReceipt(a.order.id);
    expect(withCash.jobs[1]?.ticket.openDrawer).toBeUndefined();
    const copy = (await readOrder(a.db, a.order.id))?.events?.find((e) => e.kind === 'reprinted');
    expect(copy?.data).toMatchObject({ ticket: 'receipt' });

    const withCard = printer();
    const b = await tablet(withCard.driver);
    await b.commands.pay(b.order.id, {
      checkId: b.order.checks[0]?.id ?? '',
      method: 'card',
      amount: 5000,
      tip: 0,
      reference: '4242',
    });
    await b.commands.printReceipt(b.order.id);
    expect(withCard.jobs[0]?.ticket.openDrawer).toBeUndefined();
  });
});

/** The same database, seen from another person or another tablet. */
function commandsFor(
  db: Awaited<ReturnType<typeof tablet>>['db'],
  who: typeof WHO,
  driver: PrintDriver,
) {
  let clock = Date.parse('2026-12-13T19:00:00Z');
  return createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
}

describe('who may take a payment and print the receipt (pos.pay, #727)', () => {
  const WAITER = { ...WHO, permissions: ['pos.sell'] as Permission[] };

  it('refuses a payment from a person without pos.pay and saves nothing', async () => {
    const { db, order } = await tablet(printer().driver);
    const waiter = commandsFor(db, WAITER, printer().driver);
    const before = await db.query(`SELECT rev FROM order_pending`);
    await expect(waiter.pay(order.id, cash(order, 5000))).rejects.toMatchObject({
      code: 'pay_permission_missing',
    });
    expect((await readOrder(db, order.id))?.payments ?? []).toHaveLength(0);
    expect(await db.query(`SELECT rev FROM order_pending`)).toEqual(before);
  });

  it('refuses the receipt, first copy or reprint, and prints nothing', async () => {
    const paid = printer();
    const { db, commands, order } = await tablet(paid.driver);
    await commands.pay(order.id, cash(order, 5000));
    const quiet = printer();
    const waiter = commandsFor(db, WAITER, quiet.driver);
    await expect(waiter.printReceipt(order.id)).rejects.toMatchObject({
      code: 'pay_permission_missing',
    });
    await commands.printReceipt(order.id);
    await expect(waiter.printReceipt(order.id)).rejects.toMatchObject({
      code: 'pay_permission_missing',
    });
    expect(quiet.jobs).toHaveLength(0);
  });
});

describe('the cash drawer (#727)', () => {
  it('opens only on the tablet that took the cash', async () => {
    const taker = printer();
    const { db, commands, order } = await tablet(taker.driver);
    await commands.pay(order.id, cash(order, 5000));
    // Another tablet of the same check prints the first receipt: its drawer holds no cash.
    const other = printer();
    const elsewhere = commandsFor(db, { ...WHO, deviceId: id(901) }, other.driver);
    expect(await elsewhere.printReceipt(order.id)).toEqual({ ok: true });
    expect(other.jobs[0]?.ticket.openDrawer).toBeUndefined();
  });

  it('is not pulsed again by a retry after a printer that answered too late', async () => {
    const { jobs, driver, state } = printer({ ok: false, reason: 'timeout' });
    const { commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    expect(jobs[0]?.ticket.openDrawer).toBe(true);
    state.answer = { ok: true };
    await commands.printReceipt(order.id);
    expect(jobs[1]?.id).toBe(jobs[0]?.id);
    expect(jobs[1]?.ticket.openDrawer).toBeUndefined();
  });

  it('is still pulsed by a retry after a printer that said it did not print', async () => {
    const { jobs, driver, state } = printer({ ok: false, reason: 'paper_out' });
    const { commands, order } = await tablet(driver);
    await commands.pay(order.id, cash(order, 5000));
    await commands.printReceipt(order.id);
    state.answer = { ok: true };
    await commands.printReceipt(order.id);
    expect(jobs[1]?.ticket.openDrawer).toBe(true);
  });
});
