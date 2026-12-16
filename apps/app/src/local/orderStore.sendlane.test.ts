import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1038 item 3: a printer that is slow or stuck holds the ticket of its own station, never
// the commands of other tables.

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_A = id(401);
const TABLE_B = id(402);
const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(700, 'Cocina', 'kitchen');
const BARRA = station(701, 'Barra', 'bar');
const TACO = { ...PASTOR, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };

/** A printer whose tickets wait until the test lets them out (a stalled printer). */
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
      stations: [COCINA, BARRA],
      menu_items: [TACO, BEBIDA],
      staff: [ANA],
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

describe('printing outside the command chain (#1038)', () => {
  it('a printer stuck on table A does not stop an add on table B', async () => {
    const { jobs, waiting, driver } = stalledPrinter(() => true);
    const { commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const sending = commands.sendOrder(a.id);
    await until(() => jobs.length === 1);

    const added = commands.addDish({ orderId: null, tableId: TABLE_B }, { menuItemId: BEBIDA.id });
    expect(await settledWithin(added)).toBe(true);
    expect(waiting).toHaveLength(1);

    waiting[0]?.release();
    const result = await sending;
    expect(result.sent).toEqual([{ stationName: 'Cocina', lines: 1 }]);
  });

  it('table B changes its own order, and sends to another station, while table A is stuck', async () => {
    const { jobs, waiting, driver } = stalledPrinter((job) => job.stationName === 'Cocina');
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const b = await commands.addDish(
      { orderId: null, tableId: TABLE_B },
      { menuItemId: BEBIDA.id },
    );
    const sendingA = commands.sendOrder(a.id);
    await until(() => waiting.length === 1);

    const more = commands.addDish({ orderId: b.id, tableId: null }, { menuItemId: BEBIDA.id });
    expect(await settledWithin(more)).toBe(true);
    const sentB = commands.sendOrder(b.id);
    expect(await settledWithin(sentB)).toBe(true);
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina', 'Barra']);
    const savedB = await readOrder(db, b.id);
    expect(savedB?.lines?.every((l) => l.sent_at != null)).toBe(true);

    waiting[0]?.release();
    await sendingA;
  });

  it('tickets of one station come out in the order they were sent, and a stuck one holds only its station', async () => {
    const { jobs, waiting, driver } = stalledPrinter((job) => job.stationName === 'Cocina');
    const { commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const b = await commands.addDish({ orderId: null, tableId: TABLE_B }, { menuItemId: TACO.id });
    const sendingA = commands.sendOrder(a.id);
    await until(() => waiting.length === 1);
    const sendingB = commands.sendOrder(b.id);
    // B's kitchen ticket waits for A's: the printer is one, and A's was sent first.
    expect(await settledWithin(sendingB)).toBe(false);
    expect(jobs).toHaveLength(1);

    waiting[0]?.release();
    await until(() => waiting.length === 2);
    expect(jobs.map((j) => j.id.split(':')[0])).toEqual([a.id, b.id]);
    waiting[1]?.release();
    await Promise.all([sendingA, sendingB]);
  });

  it('a change to the order being sent waits for its ticket, so the dish prints once', async () => {
    const { jobs, waiting, driver } = stalledPrinter(() => true);
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const [line] = a.lines ?? [];
    const sending = commands.sendOrder(a.id);
    await until(() => waiting.length === 1);

    const removing = commands.removeDish(a.id, line?.id ?? '');
    expect(await settledWithin(removing)).toBe(false);

    waiting[0]?.release();
    await sending;
    // The dish was sent, so it can no longer be taken off as if it were never sent.
    await expect(removing).rejects.toThrow();
    const saved = await readOrder(db, a.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
    expect(jobs).toHaveLength(1);
  });

  it('a send tapped twice on a stalled printer prints one ticket', async () => {
    const { jobs, waiting, driver } = stalledPrinter(() => true);
    const { commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const first = commands.sendOrder(a.id);
    await until(() => waiting.length === 1);
    const second = commands.sendOrder(a.id);
    waiting[0]?.release();
    const [one, two] = await Promise.all([first, second]);
    expect(jobs).toHaveLength(1);
    expect(one.sent).toHaveLength(1);
    expect(two.sent).toEqual([]);
  });

  it('a timeout on the stuck ticket leaves its lines unsent and records the failure', async () => {
    const { waiting, driver } = stalledPrinter(() => true);
    const { db, commands } = await tablet(driver);
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    const sending = commands.sendOrder(a.id);
    await until(() => waiting.length === 1);
    waiting[0]?.release({ ok: false, reason: 'timeout' });
    const result = await sending;
    expect(result.failed.map((f) => f.reason)).toEqual(['timeout']);
    const saved = await readOrder(db, a.id);
    expect(saved?.lines?.every((l) => l.sent_at == null)).toBe(true);
    expect(saved?.events?.some((e) => e.kind === 'print_failed')).toBe(true);
  });

  it('a dish added while the kitchen ticket is out waits for the next Enviar', async () => {
    const { jobs, waiting, driver } = stalledPrinter((job) => job.stationName === 'Cocina');
    const { db, commands } = await tablet(driver);
    let a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    a = await commands.addDish({ orderId: a.id, tableId: null }, { menuItemId: BEBIDA.id });
    const sending = commands.sendOrder(a.id);
    await until(() => waiting.length === 1);
    const adding = commands.addDish({ orderId: a.id, tableId: null }, { menuItemId: BEBIDA.id });
    waiting[0]?.release();
    await sending;
    await adding;
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina', 'Barra']);
    // The bar ticket carries the one drink that was there at the tap, not the later one.
    expect(jobs[1]?.id.split(':')[2]?.split(',')).toHaveLength(1);
    const saved = await readOrder(db, a.id);
    expect(saved?.lines?.filter((l) => l.sent_at == null)).toHaveLength(1);
  });

  it('a database error right after the ticket came out does not print it again', async () => {
    const trouble = { armed: false };
    const jobs: PrintJob[] = [];
    const driver: PrintDriver = {
      print: (job) => {
        jobs.push(job);
        trouble.armed = true;
        return Promise.resolve({ ok: true });
      },
    };
    const { db, commands } = await tablet(driver);
    const real = db.query.bind(db);
    Object.defineProperty(db, 'query', {
      value: (...args: Parameters<typeof real>) => {
        if (trouble.armed) {
          trouble.armed = false;
          return Promise.reject(new Error('disk error'));
        }
        return real(...args);
      },
    });
    const a = await commands.addDish({ orderId: null, tableId: TABLE_A }, { menuItemId: TACO.id });
    await expect(commands.sendOrder(a.id)).rejects.toThrow('disk error');
    const again = await commands.sendOrder(a.id);
    expect(jobs).toHaveLength(1);
    expect(again.sent).toEqual([{ stationName: 'Cocina', lines: 1 }]);
    const saved = await readOrder(db, a.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
  });
});
