import type { Permission, Station } from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import {
  AGUA,
  ANA,
  id,
  item,
  LOCATION_ID,
  PASTOR,
  snapshotOf,
  VOID_MANAGER,
} from './fixtures.testing';
import { unprintedKitchenLines } from './orderDocs';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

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
const SIN_ESTACION = item(203, 'Elote', 2000);

/** A printer that records what it is given and answers as told, per station name. */
function printer(answers: Record<string, PrintOutcome> = {}) {
  // `answers` may be changed by the test between sends: a printer plugged back in.
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(answers[job.stationName] ?? { ok: true });
    },
  };
  return { jobs, driver, answers };
}

async function tablet(driver: PrintDriver, stations: Station[] = [COCINA, BARRA]) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations,
      menu_items: [TACO, BEBIDA, SIN_ESTACION],
      staff: [ANA, VOID_MANAGER],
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

const names = (jobs: PrintJob[]) => jobs.map((j) => j.stationName).sort();

describe('send to kitchen and bar', () => {
  it('prints one ticket per station and marks every line sent', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id, qty: 2 },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const result = await commands.sendOrder(order.id);

    expect(names(jobs)).toEqual(['Barra', 'Cocina']);
    expect(result.sent.map((s) => s.stationName).sort()).toEqual(['Barra', 'Cocina']);
    expect(result.failed).toEqual([]);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
    expect(saved?.events?.filter((e) => e.kind === 'sent')).toHaveLength(2);
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      order.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(2);
  });

  it('a second send prints only the lines added since, marked as an addition', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(first.id);
    jobs.length = 0;
    const again = await commands.sendOrder(first.id);
    expect(jobs).toEqual([]);
    expect(again.sent).toEqual([]);

    await commands.addDish({ orderId: first.id, tableId: null }, { menuItemId: BEBIDA.id });
    const result = await commands.sendOrder(first.id);
    expect(names(jobs)).toEqual(['Barra']);
    expect(result.sent).toHaveLength(1);
    expect(jobs[0]?.ticket.kind).toBe('kitchen');
  });

  it('a second ticket to a station that already cooks for the table is marked as an addition', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    // And one for a dish with no station, which is cooked in the first kitchen station too.
    await commands.sendOrder(order.id);
    await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: SIN_ESTACION.id });
    jobs.length = 0;
    await commands.sendOrder(order.id);
    const text = (job: PrintJob | undefined) =>
      JSON.stringify(job?.ticket.blocks ?? []).toLowerCase();
    expect(jobs).toHaveLength(1);
    expect(text(jobs[0])).toContain(paper.kitchen.addition.toLowerCase());
  });

  // ERMO decided 2026-12-19 (#1130): a printer that does not answer never stops service.
  it('a printer that does not answer still counts the lines as sent, and says so', async () => {
    const { jobs, driver } = printer({ Barra: { ok: false, reason: 'offline' } });
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    const result = await commands.sendOrder(order.id);

    expect(result.unprinted).toMatchObject([{ stationName: 'Barra', reason: 'offline' }]);
    expect(result.failed).toEqual([]);
    expect(result.sent.map((s) => s.stationName)).toEqual(['Cocina']);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.every((l) => l.sent_at != null)).toBe(true);
    // The trail says the bar's ticket did not come out, and a `sent` event covers it.
    const failure = saved?.events?.find((e) => e.kind === 'print_failed');
    expect(failure?.data).toMatchObject({ ticket: 'kitchen', reason: 'offline' });
    expect(saved?.events?.filter((e) => e.kind === 'sent')).toHaveLength(2);

    // Sent is sent: the next Enviar prints nothing, and sent_at never moves.
    const before = saved?.lines?.map((l) => l.sent_at);
    jobs.length = 0;
    const second = await commands.sendOrder(order.id);
    expect(second).toEqual({ sent: [], failed: [], unprinted: [] });
    expect(jobs).toHaveLength(0);
    expect((await readOrder(db, order.id))?.lines?.map((l) => l.sent_at)).toEqual(before);
  });

  it('the next Enviar of the station also prints the dishes whose ticket never came out (#1130)', async () => {
    const { jobs, driver, answers } = printer({ Cocina: { ok: false, reason: 'paper_out' } });
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    const first = await commands.sendOrder(order.id);
    expect(first.unprinted).toHaveLength(1);
    const owedId = first.unprinted[0]?.lineIds[0];

    // Paper is back; a second dish is added and sent: the first dish is on the ticket too.
    answers.Cocina = { ok: true };
    jobs.length = 0;
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    const second = await commands.sendOrder(order.id);
    expect(second.unprinted).toEqual([]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).toContain(owedId);
    expect(JSON.stringify(jobs[0]?.ticket.blocks).toLowerCase().split('taco').length - 1).toBe(2);
    // A copy recorded for the owed dish clears it: a third Enviar never prints it again.
    const saved = await readOrder(db, order.id);
    expect(saved?.events?.filter((e) => e.kind === 'reprinted')).toHaveLength(1);
    jobs.length = 0;
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(order.id);
    expect(jobs[0]?.id).not.toContain(owedId);
  });

  // #1148: the ticket that carried the owed dish is on paper, but its save failed: the owed dish
  // is not printed a third time, and its copy is recorded by the next Enviar.
  it('an owed dish printed on a ticket whose save failed is recorded, not printed again', async () => {
    const { jobs, driver, answers } = printer({ Cocina: { ok: false, reason: 'paper_out' } });
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    const first = await commands.sendOrder(order.id);
    const owedId = first.unprinted[0]?.lineIds[0] ?? '';
    answers.Cocina = { ok: true };
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    const realBatch = db.batch.bind(db);
    let broken = true;
    db.batch = (...args: Parameters<typeof realBatch>) => {
      if (broken) {
        broken = false;
        return Promise.reject(new Error('disk full'));
      }
      return realBatch(...args);
    };
    jobs.length = 0;
    await expect(commands.sendOrder(order.id)).rejects.toThrow('disk full');
    expect(jobs).toHaveLength(1);

    jobs.length = 0;
    await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(0);
    const saved = await readOrder(db, order.id);
    expect((saved?.lines ?? []).every((l) => l.sent_at != null)).toBe(true);
    expect(saved === null ? null : unprintedKitchenLines(saved, COCINA.id).size).toBe(0);
    expect((saved?.events ?? []).filter((e) => e.kind === 'reprinted')).toHaveLength(1);

    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).not.toContain(owedId);
  });

  it('"Sí, salió" on a ticket that carried an owed dish clears it too (#1130)', async () => {
    const { jobs, driver, answers } = printer({ Cocina: { ok: false, reason: 'paper_out' } });
    const { commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    const first = await commands.sendOrder(order.id);
    const owedId = first.unprinted[0]?.lineIds[0] ?? '';
    answers.Cocina = { ok: false, reason: 'timeout' };
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    const second = await commands.sendOrder(order.id);
    const lineIds = second.failed[0]?.lineIds ?? [];
    expect(lineIds).toContain(owedId);
    await commands.confirmSent(order.id, COCINA.id, lineIds);

    answers.Cocina = { ok: true };
    jobs.length = 0;
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).not.toContain(owedId);
  });

  it('with no printer on the device the lines are still sent', async () => {
    const { db, commands } = await tablet({
      print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
    });
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    const result = await commands.sendOrder(order.id);
    expect(result.unprinted).toMatchObject([{ stationName: 'Cocina', reason: 'no_printer' }]);
    expect(result.failed).toEqual([]);
    const saved = await readOrder(db, order.id);
    expect(saved?.lines?.[0]?.sent_at).not.toBeNull();
    // A tablet with no printer tried nothing, so there is no print_failed on the trail.
    expect(saved?.events?.some((e) => e.kind === 'print_failed')).toBe(false);
  });

  it('a dish with no station goes to the first station', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: SIN_ESTACION.id },
    );
    await commands.sendOrder(order.id);
    expect(names(jobs)).toEqual(['Cocina']);
  });

  it('refuses to send when the restaurant has no station, and marks nothing', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver, []);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: SIN_ESTACION.id },
    );
    await expect(commands.sendOrder(order.id)).rejects.toMatchObject({ code: 'no_stations' });
    expect(jobs).toEqual([]);
    expect((await readOrder(db, order.id))?.lines?.[0]?.sent_at).toBeNull();
  });

  // #803: a database error while recording one station's failure must not stop the others.
  it('a database error recording one station failure still sends the other stations', async () => {
    const { driver } = printer({ Cocina: { ok: false, reason: 'offline' } });
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    // The first write after this point (the kitchen's print_failed) fails; the next ones work.
    const realBatch = db.batch.bind(db);
    let broken = true;
    db.batch = (...args: Parameters<typeof realBatch>) => {
      if (broken) {
        broken = false;
        return Promise.reject(new Error('disk full'));
      }
      return realBatch(...args);
    };
    // #1148: the dish is never marked sent without its `print_failed` (one save for both), so
    // the failure is told, the bar still goes out, and the kitchen's dish stays unsent.
    await expect(commands.sendOrder(order.id)).rejects.toMatchObject({
      message: 'disk full',
      // What the other stations saved goes with the error, so the screen can still tell it.
      partial: { sent: [{ stationName: 'Barra' }], unprinted: [] },
    });
    const saved = await readOrder(db, order.id);
    const bySent = Object.fromEntries((saved?.lines ?? []).map((l) => [l.name, l.sent_at != null]));
    expect(bySent).toEqual({ [TACO.name]: false, [BEBIDA.name]: true });
    expect((saved?.events ?? []).filter((e) => e.kind === 'print_failed')).toHaveLength(0);

    // The next Enviar sends it, with its `print_failed`, so it is owed.
    const retry = await commands.sendOrder(order.id);
    expect(retry.unprinted).toMatchObject([{ stationName: 'Cocina', reason: 'offline' }]);
    const after = await readOrder(db, order.id);
    expect((after?.events ?? []).filter((e) => e.kind === 'print_failed')).toHaveLength(1);
    expect(after === null ? null : unprintedKitchenLines(after, COCINA.id).size).toBe(1);
  });

  // #1148 (the retired browser test "a dish taken off after the failure is no longer offered"):
  // a sent-anyway dish that is voided afterwards is not offered to another printer, and the next
  // ticket leaves it out.
  it('a dish voided after its ticket failed is no longer owed or reprinted', async () => {
    const { jobs, driver, answers } = printer({ Cocina: { ok: false, reason: 'paper_out' } });
    const { commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    const first = await commands.sendOrder(order.id);
    const owedId = first.unprinted[0]?.lineIds[0] ?? '';
    order = await commands.voidDish(order.id, owedId, {
      reasonCode: 'wrong_item',
      note: '',
      wasPrepared: false,
      authorizer: {
        staffId: VOID_MANAGER.id,
        keys: { proofKey: crypto.getRandomValues(new Uint8Array(32)) },
      },
    });
    answers.Cocina = { ok: true };
    jobs.length = 0;
    await expect(
      commands.rerouteKitchen(order.id, COCINA.id, [owedId], {
        printerId: 'p',
        name: 'Barra',
        fromName: 'Cocina',
      }),
    ).rejects.toMatchObject({ code: 'nothing_to_send' });
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(order.id);
    const ticket = jobs.find((j) => j.ticket.kind === 'kitchen' && j.ticket.copy !== true);
    expect(ticket?.id).not.toContain(owedId);
  });
});
