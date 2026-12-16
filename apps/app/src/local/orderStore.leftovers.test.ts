import type { Permission, Station } from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, AGUA, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1038: what is left of "Enviar" after the first slice.
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const TABLE_ID = id(401);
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

function printer(answers: Record<string, PrintOutcome> = {}) {
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(answers[job.stationName] ?? { ok: true });
    },
  };
  return { jobs, driver, answers };
}

async function tablet(driver: PrintDriver) {
  const memory = openTestDb();
  const base = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(base);
  await applySnapshot(
    base,
    snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
  );
  // A database that refuses the next save when told to.
  const flaky = { failNext: false };
  const db = Object.create(base, {
    batch: {
      value: (...args: Parameters<typeof base.batch>) => {
        if (flaky.failNext) {
          flaky.failNext = false;
          return Promise.reject(new Error('disk full'));
        }
        return base.batch(...args);
      },
    },
  }) as typeof base;
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands, flaky };
}

async function twoDishes(commands: Awaited<ReturnType<typeof tablet>>['commands']) {
  let order = await commands.addDish({ orderId: null, tableId: TABLE_ID }, { menuItemId: TACO.id });
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  return order;
}

describe('send only some', () => {
  it('sends the lines named and leaves the others unsent', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await twoDishes(commands);
    const taco = order.lines?.find((l) => l.menu_item_id === TACO.id);
    const result = await commands.sendOrder(order.id, [taco?.id ?? '']);
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina']);
    expect(result.sent.map((s) => s.stationName)).toEqual(['Cocina']);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.filter((l) => l.sent_at != null)).toHaveLength(1);
  });
});

describe('a ticket that may have come out', () => {
  it('says which station and lines a timeout left unsent', async () => {
    const { driver } = printer({ Cocina: { ok: false, reason: 'timeout' } });
    const { commands } = await tablet(driver);
    const order = await twoDishes(commands);
    const result = await commands.sendOrder(order.id);
    const taco = order.lines?.find((l) => l.menu_item_id === TACO.id);
    expect(result.failed).toEqual([
      { stationId: COCINA.id, stationName: 'Cocina', reason: 'timeout', lineIds: [taco?.id] },
    ]);
  });

  it('"Sí, salió" marks the lines sent and prints nothing', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await twoDishes(commands);
    const taco = order.lines?.find((l) => l.menu_item_id === TACO.id);
    await commands.confirmSent(order.id, COCINA.id, [taco?.id ?? '']);
    expect(jobs).toEqual([]);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.find((l) => l.id === taco?.id)?.sent_at).toBeTruthy();
    expect(saved?.lines?.find((l) => l.menu_item_id === BEBIDA.id)?.sent_at ?? null).toBeNull();
    expect(saved?.events?.filter((e) => e.kind === 'sent')).toHaveLength(1);
  });

  it('"Reimprimir" prints a copy that says to prepare it, and marks the lines sent once it comes out', async () => {
    const { jobs, driver, answers } = printer();
    const { db, commands } = await tablet(driver);
    const order = await twoDishes(commands);
    const taco = order.lines?.find((l) => l.menu_item_id === TACO.id);
    const ids = [taco?.id ?? ''];

    answers.Cocina = { ok: false, reason: 'offline' };
    expect(await commands.reprintUnsure(order.id, COCINA.id, ids)).toEqual({
      ok: false,
      reason: 'offline',
    });
    expect((await readOrder(db, order.id))?.lines?.some((l) => l.sent_at != null)).toBe(false);

    answers.Cocina = { ok: true };
    jobs.length = 0;
    expect(await commands.reprintUnsure(order.id, COCINA.id, ids)).toEqual({ ok: true });
    const [job] = jobs;
    expect(job?.ticket.copy).toBe(true);
    expect(JSON.stringify(job?.ticket.blocks)).toContain(paper.kitchen.firstMayBeMissing);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.find((l) => l.id === taco?.id)?.sent_at).toBeTruthy();
  });
});

describe('a save that fails after the ticket came out', () => {
  it('the next send does not print that ticket again', async () => {
    const { jobs, driver } = printer();
    const { db, commands, flaky } = await tablet(driver);
    const order = await twoDishes(commands);
    flaky.failNext = true;
    await expect(commands.sendOrder(order.id)).rejects.toThrow();
    // The other station was still tried: one failed save does not end the loop.
    const printedFirst = jobs.length;
    expect(printedFirst).toBe(2);

    const again = await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(printedFirst);
    expect(again.failed).toEqual([]);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
  });

  it('a dish added before the retry goes alone: the one already on paper is not printed again', async () => {
    const { jobs, driver } = printer();
    const { db, commands, flaky } = await tablet(driver);
    const order = await twoDishes(commands);
    flaky.failNext = true;
    await expect(commands.sendOrder(order.id)).rejects.toThrow();
    jobs.length = 0;

    // A second taco for the same station, then the retry.
    await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    const again = await commands.sendOrder(order.id);
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina']);
    // The job id is the order, the station and the line ids it prints: one line, no comma.
    expect(jobs[0]?.id.split(':')[2]).not.toContain(',');
    expect(again.failed).toEqual([]);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
    // The first taco was marked sent without a ticket: two `sent` events for Cocina.
    expect(
      saved?.events?.filter((e) => e.kind === 'sent' && e.data?.station_id === COCINA.id),
    ).toHaveLength(2);
  });

  async function printedNotSaved() {
    const { jobs, driver } = printer();
    const t = await tablet(driver);
    const order = await twoDishes(t.commands);
    t.flaky.failNext = true;
    await expect(t.commands.sendOrder(order.id)).rejects.toThrow();
    jobs.length = 0;
    const taco = order.lines?.find((l) => l.station_id === COCINA.id);
    return { ...t, jobs, order, taco };
  }

  it('the same dish tapped again (merge) does not swallow the one on paper: only the new one prints', async () => {
    const { db, commands, jobs, order, taco } = await printedNotSaved();
    await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: TACO.id },
      { merge: true },
    );
    await commands.sendOrder(order.id);
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina']);
    const printed = jobs[0]?.id.split(':')[2] ?? '';
    expect(printed).not.toContain(',');
    expect(printed).not.toBe(taco?.id);
    const saved = await readOrder(db, order.id);
    const first = saved?.lines?.find((l) => l.id === taco?.id);
    expect(first?.sent_at).toBeTruthy();
    expect(first?.void).toBeFalsy();
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
  });

  it('the same dish tapped on the table (no order id) also goes alone', async () => {
    const { db, commands, jobs, order, taco } = await printedNotSaved();
    await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
      { merge: true },
    );
    await commands.sendOrder(order.id);
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina']);
    expect(jobs[0]?.id.split(':')[2]).not.toBe(taco?.id);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.find((l) => l.id === taco?.id)?.sent_at).toBeTruthy();
  });

  it('joining the table into another counts the dish on paper as sent: a manager must allow it', async () => {
    const { driver } = printer();
    const { commands, flaky } = await tablet(driver);
    // Only the taco: the one dish whose ticket came out and whose save failed.
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    flaky.failNext = true;
    await expect(commands.sendOrder(order.id)).rejects.toThrow();
    const other = await commands.addDish(
      { orderId: null, tableId: null },
      { menuItemId: BEBIDA.id },
    );
    await expect(commands.mergeOrders(order.id, other.id)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
  });

  it('editing the dish on paper is refused as already sent: it needs a void, which prints a cancellation', async () => {
    const { db, commands, jobs, order, taco } = await printedNotSaved();
    await expect(
      commands.replaceDish(order.id, taco?.id ?? '', { menuItemId: TACO.id, qty: 3 }),
    ).rejects.toMatchObject({ code: 'line_sent' });
    await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(0);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.find((l) => l.id === taco?.id)?.sent_at).toBeTruthy();
  });

  it('removing the dish on paper is refused as already sent: it does not vanish with no cancellation', async () => {
    const { db, commands, jobs, order, taco } = await printedNotSaved();
    await expect(commands.removeDish(order.id, taco?.id ?? '')).rejects.toMatchObject({
      code: 'line_sent',
    });
    await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(0);
    const saved = await readOrder(db, order.id);
    const line = saved?.lines?.find((l) => l.id === taco?.id);
    expect(line?.sent_at).toBeTruthy();
    expect(line?.void).toBeFalsy();
  });
});
