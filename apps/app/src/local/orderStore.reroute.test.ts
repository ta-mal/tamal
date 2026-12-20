import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { unprintedKitchenLines } from './orderDocs';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1038: a kitchen ticket that did not come out goes to another printer of the location, on the
// waiter's tap. The lines are marked sent, and the order's trail says `print_rerouted` (contract
// 5.6) with the printer it went to and the one it should have gone to.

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
const TO = { printerId: 'p-barra', name: 'Barra', fromName: 'Cocina' };

function printer() {
  const jobs: PrintJob[] = [];
  // The printer of a station that is down answers offline; a job sent to another printer by id
  // answers what `byPrinter` says (ok unless told otherwise).
  const state = {
    down: new Set<string>(),
    byPrinter: { ok: true } as PrintOutcome,
  };
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      if (job.printerId !== undefined) return Promise.resolve(state.byPrinter);
      const own: PrintOutcome = state.down.has(job.stationName)
        ? { ok: false, reason: 'offline' }
        : { ok: true };
      return Promise.resolve(own);
    },
  };
  return { jobs, driver, state };
}

async function tablet(driver: PrintDriver, permissions: Permission[] = ['pos.sell']) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-17T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions },
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}

async function failedKitchen() {
  const fake = printer();
  const { db, commands } = await tablet(fake.driver);
  let order = await commands.addDish(
    { orderId: null, tableId: TABLE_ID },
    { menuItemId: TACO.id, qty: 2 },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  fake.state.down.add('Cocina');
  const result = await commands.sendOrder(order.id);
  fake.jobs.length = 0;
  // #1130: a ticket that did not come out is sent anyway; `failed` below is what it still owes.
  return { ...fake, db, commands, order, result: { ...result, failed: result.unprinted } };
}

describe('send a failed kitchen ticket to another printer', () => {
  it('prints it there, marks its lines sent and records `print_rerouted`', async () => {
    const { jobs, db, commands, order, result } = await failedKitchen();
    const failure = result.failed[0];
    expect(failure?.stationId).toBe(COCINA.id);

    const outcome = await commands.rerouteKitchen(order.id, COCINA.id, failure?.lineIds ?? [], TO);

    expect(outcome).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.printerId).toBe('p-barra');
    expect(jobs[0]?.stationName).toBe('Cocina');
    expect(jobs[0]?.ticket.copy).not.toBe(true);
    expect(JSON.stringify(jobs[0]?.ticket.blocks).toLowerCase()).toContain('taco');
    const saved = await readOrder(db, order.id);
    const taco = (saved?.lines ?? []).filter((l) => l.menu_item_id === TACO.id);
    expect(taco.every((l) => l.sent_at != null)).toBe(true);
    const events = (saved?.events ?? []).filter((e) => e.kind === 'print_rerouted');
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({
      ticket: 'kitchen',
      station_id: COCINA.id,
      line_ids: failure?.lineIds,
      printer: 'Barra',
      from_printer: 'Cocina',
    });
    // The next send prints nothing for Cocina again: its lines are sent.
    jobs.length = 0;
    await commands.sendOrder(order.id);
    expect(jobs.filter((j) => j.stationName === 'Cocina')).toHaveLength(0);
  });

  it('keeps the lines sent and records the failure when the other printer fails too', async () => {
    const { jobs, state, db, commands, order, result } = await failedKitchen();
    state.byPrinter = { ok: false, reason: 'paper_out' };

    const outcome = await commands.rerouteKitchen(
      order.id,
      COCINA.id,
      result.failed[0]?.lineIds ?? [],
      TO,
    );

    expect(outcome).toEqual({ ok: false, reason: 'paper_out' });
    expect(jobs).toHaveLength(1);
    const saved = await readOrder(db, order.id);
    const taco = (saved?.lines ?? []).filter((l) => l.menu_item_id === TACO.id);
    expect(taco.every((l) => l.sent_at != null)).toBe(true);
    expect((saved?.events ?? []).filter((e) => e.kind === 'print_rerouted')).toHaveLength(0);
    const failures = (saved?.events ?? []).filter((e) => e.kind === 'print_failed');
    expect(failures.at(-1)?.data).toMatchObject({ station_id: COCINA.id, reason: 'paper_out' });
  });

  it('does not print lines whose ticket already came out but whose save failed', async () => {
    const fake = printer();
    const { db, commands } = await tablet(fake.driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    const lineIds = (order.lines ?? []).map((l) => l.id);
    // The ticket comes out, then the save of "sent" fails.
    const realBatch = db.batch.bind(db);
    let broken = true;
    db.batch = (...args: Parameters<typeof realBatch>) => {
      if (broken) {
        broken = false;
        return Promise.reject(new Error('disk full'));
      }
      return realBatch(...args);
    };
    await expect(commands.sendOrder(order.id)).rejects.toThrow('disk full');
    fake.jobs.length = 0;

    await expect(commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO)).rejects.toMatchObject({
      code: 'nothing_to_send',
    });
    expect(fake.jobs).toHaveLength(0);
  });

  it('does not print twice when the save after a rerouted ticket fails', async () => {
    const { jobs, db, commands, order, result } = await failedKitchen();
    const lineIds = result.failed[0]?.lineIds ?? [];
    const realBatch = db.batch.bind(db);
    let broken = true;
    db.batch = (...args: Parameters<typeof realBatch>) => {
      if (broken) {
        broken = false;
        return Promise.reject(new Error('disk full'));
      }
      return realBatch(...args);
    };
    await expect(commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO)).rejects.toThrow(
      'disk full',
    );
    expect(jobs).toHaveLength(1);

    // The paper is out: another tap, or the next Enviar, never prints those lines again.
    await expect(commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO)).rejects.toMatchObject({
      code: 'nothing_to_send',
    });
    await commands.sendOrder(order.id);
    expect(jobs.filter((j) => j.stationName === 'Cocina')).toHaveLength(1);
  });

  // #1148: the lines are already sent (sent anyway), so the next Enviar has nothing to save; it
  // still writes the `print_rerouted` the failed save lost, and the dishes are no longer owed.
  it('does not print the rerouted ticket again when its save failed, the lines stay sent (#1070)', async () => {
    const { jobs, db, commands, order, result } = await failedKitchen();
    const lineIds = result.failed[0]?.lineIds ?? [];
    const realBatch = db.batch.bind(db);
    let broken = true;
    db.batch = (...args: Parameters<typeof realBatch>) => {
      if (broken) {
        broken = false;
        return Promise.reject(new Error('disk full'));
      }
      return realBatch(...args);
    };
    await expect(commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO)).rejects.toThrow(
      'disk full',
    );

    jobs.length = 0;
    await commands.sendOrder(order.id);

    const saved = await readOrder(db, order.id);
    expect(jobs).toHaveLength(0);
    expect(
      (saved?.lines ?? [])
        .filter((l) => l.menu_item_id === TACO.id)
        .every((l) => l.sent_at != null),
    ).toBe(true);
    const rerouted = (saved?.events ?? []).filter((e) => e.kind === 'print_rerouted');
    expect(rerouted).toHaveLength(1);
    expect(rerouted[0]?.data).toMatchObject({ station_id: COCINA.id, printer: 'Barra' });
    expect(saved === null ? null : unprintedKitchenLines(saved, COCINA.id).size).toBe(0);
    // Said once: another Enviar writes nothing more.
    await commands.sendOrder(order.id);
    const again = await readOrder(db, order.id);
    expect((again?.events ?? []).filter((e) => e.kind === 'print_rerouted')).toHaveLength(1);
  });

  it('refuses lines that already went out and a device that may not sell', async () => {
    const { jobs, commands, order, result } = await failedKitchen();
    const lineIds = result.failed[0]?.lineIds ?? [];
    await commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO);
    jobs.length = 0;

    await expect(commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO)).rejects.toMatchObject({
      code: 'nothing_to_send',
    });
    expect(jobs).toHaveLength(0);

    const other = await tablet(printer().driver, []);
    await expect(
      other.commands.rerouteKitchen(order.id, COCINA.id, lineIds, TO),
    ).rejects.toMatchObject({ code: 'sell_permission_missing' });
  });
});

describe('a rerouted ticket that timed out', () => {
  async function timedOut() {
    const setup = await failedKitchen();
    const lineIds = setup.result.failed[0]?.lineIds ?? [];
    setup.state.byPrinter = { ok: false, reason: 'timeout' };
    expect(await setup.commands.rerouteKitchen(setup.order.id, COCINA.id, lineIds, TO)).toEqual({
      ok: false,
      reason: 'timeout',
    });
    setup.jobs.length = 0;
    return { ...setup, lineIds };
  }

  it('"Reimprimir" prints the copy at the printer it was sent to and records `print_rerouted`', async () => {
    const { jobs, state, db, commands, order, lineIds } = await timedOut();
    state.byPrinter = { ok: true };

    const outcome = await commands.reprintUnsure(order.id, COCINA.id, lineIds, TO);

    expect(outcome).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.printerId).toBe('p-barra');
    expect(jobs[0]?.ticket.copy).toBe(true);
    const saved = await readOrder(db, order.id);
    const taco = (saved?.lines ?? []).filter((l) => l.menu_item_id === TACO.id);
    expect(taco.every((l) => l.sent_at != null)).toBe(true);
    const events = (saved?.events ?? []).filter((e) => e.kind === 'print_rerouted');
    expect(events.map((e) => e.data)).toMatchObject([
      { station_id: COCINA.id, line_ids: lineIds, printer: 'Barra', from_printer: 'Cocina' },
    ]);
  });

  it('"Sí, salió" records `print_rerouted` only for the lines it marked, not ones already sent (#1070)', async () => {
    const { db, commands, order, lineIds } = await timedOut();
    const before = await readOrder(db, order.id);
    const drink = (before?.lines ?? []).find((l) => l.menu_item_id === BEBIDA.id);
    expect(drink?.sent_at).toBeTruthy();

    await commands.confirmSent(order.id, COCINA.id, [...lineIds, drink?.id ?? ''], TO);

    const saved = await readOrder(db, order.id);
    const events = (saved?.events ?? []).filter((e) => e.kind === 'print_rerouted');
    expect(events).toHaveLength(1);
    expect(events[0]?.data?.line_ids).toEqual(lineIds);
  });

  it('"Sí, salió" marks the lines sent and records `print_rerouted`', async () => {
    const { jobs, db, commands, order, lineIds } = await timedOut();

    await commands.confirmSent(order.id, COCINA.id, lineIds, TO);

    expect(jobs).toHaveLength(0);
    const saved = await readOrder(db, order.id);
    const taco = (saved?.lines ?? []).filter((l) => l.menu_item_id === TACO.id);
    expect(taco.every((l) => l.sent_at != null)).toBe(true);
    const events = (saved?.events ?? []).filter((e) => e.kind === 'print_rerouted');
    expect(events.map((e) => e.data)).toMatchObject([
      { station_id: COCINA.id, line_ids: lineIds, printer: 'Barra', from_printer: 'Cocina' },
    ]);
  });
});
