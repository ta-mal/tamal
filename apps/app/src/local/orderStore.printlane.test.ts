import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1038 item 3, second half: bills, receipts, reprints and void tickets also print outside the
// command chain, so a stuck cash-desk or kitchen printer holds its own paper, not other tables.

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_A = id(401);
const TABLE_B = id(402);
const MANAGER = id(301);
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const SHIFT: Shift = {
  id: id(750),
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

/** A printer whose tickets wait until the test lets them out, for the jobs `stalled` picks. */
function stalledPrinter(stalled: (job: PrintJob) => boolean) {
  const jobs: PrintJob[] = [];
  const waiting: { job: PrintJob; release: (outcome?: PrintOutcome) => void }[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      if (!stalled(job)) return Promise.resolve({ ok: true });
      return new Promise<PrintOutcome>((resolve) => {
        waiting.push({
          job,
          release: (outcome = { ok: true }) => {
            resolve(outcome);
          },
        });
      });
    },
  };
  return { jobs, waiting, driver };
}

async function tablet(driver: PrintDriver) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [TACO, AGUA],
      staff: [ANA],
      open_shifts: [SHIFT],
      tables: [
        { id: TABLE_A, area_id: id(400), label: '1', version: 1 },
        { id: TABLE_B, area_id: id(400), label: '2', version: 1 },
      ],
    }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}

type Commands = Awaited<ReturnType<typeof tablet>>['commands'];

/** True when `work` settles while the other queued work takes its turns. */
async function settledWithin<T>(work: Promise<T>): Promise<boolean> {
  const state = { done: false };
  const mark = () => {
    state.done = true;
  };
  void work.then(mark, mark);
  for (let turn = 0; turn < 200 && !state.done; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return state.done;
}

async function until(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200 && !check(); turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(check()).toBe(true);
}

const keys = () => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const cash = (order: { checks: { id: string }[] }, amount: number) => ({
  checkId: order.checks[0]?.id ?? '',
  method: 'cash' as const,
  amount,
  tip: 0,
  tendered: amount,
});

async function elsewhere(commands: Commands, settled: Promise<unknown>[] = []) {
  const added = commands.addDish({ orderId: null, tableId: TABLE_B }, { menuItemId: AGUA.id });
  settled.push(added);
  expect(await settledWithin(added)).toBe(true);
}

describe('bills, receipts, reprints and void tickets print outside the command chain (#1038)', () => {
  it('a bill stuck at the printer does not stop an add on another table', async () => {
    const { waiting, driver } = stalledPrinter(() => true);
    const { commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const printing = commands.printBill(a.id);
    await until(() => waiting.length === 1);
    await elsewhere(commands);
    waiting[0]?.release();
    expect(await printing).toEqual({ ok: true });
  });

  it('a receipt stuck at the printer does not stop an add on another table, and is recorded once out', async () => {
    const { waiting, driver } = stalledPrinter(() => true);
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish(
      { orderId: null, tableId: TABLE_A },
      { menuItemId: TACO.id, qty: 2 },
    );
    const paid = await commands.pay(a.id, cash(a, 5000));
    const printing = commands.printReceipt(paid.id);
    await until(() => waiting.length === 1);
    await elsewhere(commands);
    waiting[0]?.release();
    expect(await printing).toEqual({ ok: true });
    const saved = await readOrder(db, a.id);
    expect(saved?.events?.filter((e) => e.kind === 'receipt_printed')).toHaveLength(1);
  });

  it('a failed receipt is recorded after the wait and never undoes the close', async () => {
    const { waiting, driver } = stalledPrinter(() => true);
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish(
      { orderId: null, tableId: TABLE_A },
      { menuItemId: TACO.id, qty: 2 },
    );
    await commands.pay(a.id, cash(a, 5000));
    const printing = commands.printReceipt(a.id);
    await until(() => waiting.length === 1);
    waiting[0]?.release({ ok: false, reason: 'timeout' });
    expect(await printing).toEqual({ ok: false, reason: 'timeout' });
    const saved = await readOrder(db, a.id);
    expect(saved?.status).toBe('closed');
    expect(saved?.events?.some((e) => e.kind === 'print_failed')).toBe(true);
  });

  it('the bills of two tables come out one after the other at the same printer', async () => {
    const { jobs, waiting, driver } = stalledPrinter(() => true);
    const { commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const b = await commands.addDish({ orderId: null, tableId: TABLE_B }, { menuItemId: TACO.id });
    const first = commands.printBill(a.id);
    await until(() => waiting.length === 1);
    const second = commands.printBill(b.id);
    expect(await settledWithin(second)).toBe(false);
    expect(jobs).toHaveLength(1);
    waiting[0]?.release();
    await until(() => waiting.length === 2);
    expect(jobs.map((j) => j.id.split(':')[0])).toEqual([a.id, b.id]);
    waiting[1]?.release();
    await Promise.all([first, second]);
  });

  it('a kitchen reprint stuck at the printer does not stop another table', async () => {
    const { jobs, waiting, driver } = stalledPrinter((job) => job.ticket.copy === true);
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    await commands.sendOrder(a.id);
    const printing = commands.reprintKitchen(a.id, COCINA.id);
    await until(() => waiting.length === 1);
    await elsewhere(commands);
    waiting[0]?.release();
    expect(await printing).toEqual({ ok: true });
    expect(jobs).toHaveLength(2);
    const saved = await readOrder(db, a.id);
    expect(saved?.events?.filter((e) => e.kind === 'reprinted')).toHaveLength(1);
  });

  it('a cancellation ticket stuck at the printer does not stop another table, and the void stands', async () => {
    const { waiting, driver } = stalledPrinter(
      (job) => job.ticket.copy !== true && job.id.includes(':void:'),
    );
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    await commands.sendOrder(a.id);
    const taco = a.lines?.[0];
    const voiding = commands.voidDish(a.id, taco?.id ?? '', {
      reasonCode: 'wrong_item',
      note: 'se equivocó',
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    await until(() => waiting.length === 1);
    await elsewhere(commands);
    const during = await readOrder(db, a.id);
    expect(during?.lines?.[0]?.void).toBeTruthy();
    waiting[0]?.release();
    await voiding;
  });

  it('a "Reimprimir" copy stuck at the printer does not stop another table', async () => {
    const { waiting, driver } = stalledPrinter((job) => job.ticket.copy === true);
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const printing = commands.reprintUnsure(a.id, COCINA.id, [a.lines?.[0]?.id ?? '']);
    await until(() => waiting.length === 1);
    await elsewhere(commands);
    waiting[0]?.release();
    expect(await printing).toEqual({ ok: true });
    const saved = await readOrder(db, a.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
  });

  it('a change to the order whose bill is at the printer waits for it', async () => {
    const { waiting, driver } = stalledPrinter(() => true);
    const { commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const printing = commands.printBill(a.id);
    await until(() => waiting.length === 1);
    const adding = commands.addDish({ orderId: a.id, tableId: null }, { menuItemId: AGUA.id });
    expect(await settledWithin(adding)).toBe(false);
    waiting[0]?.release();
    await printing;
    await adding;
  });
});
