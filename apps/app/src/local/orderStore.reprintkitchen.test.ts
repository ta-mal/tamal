import type { Permission, Station } from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, item, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// "Reimprimir comanda" (#166, design 5.8): a copy of the last ticket a station got, marked as a
// copy, on the order's trail as `reprinted`. It never marks a line sent and never sends a new one.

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

async function tablet(driver: PrintDriver, permissions: Permission[] = ['pos.sell']) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA, BARRA],
      menu_items: [TACO, BEBIDA, SIN_ESTACION],
      staff: [ANA],
    }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions },
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}

const text = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []).toLowerCase();

describe('reprint a kitchen ticket', () => {
  it('prints the last ticket of a station as a copy and records `reprinted`', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id, qty: 2 },
    );
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
    await commands.sendOrder(order.id);
    jobs.length = 0;

    expect(await commands.reprintKitchen(order.id, COCINA.id)).toEqual({ ok: true });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.stationName).toBe('Cocina');
    expect(jobs[0]?.ticket.kind).toBe('kitchen');
    expect(jobs[0]?.ticket.copy).toBe(true);
    expect(text(jobs[0])).toContain('taco');
    expect(text(jobs[0])).not.toContain('agua');
    const saved = await readOrder(db, order.id);
    const copies = (saved?.events ?? []).filter((e) => e.kind === 'reprinted');
    expect(copies).toHaveLength(1);
    expect(copies[0]?.data).toMatchObject({
      ticket: 'kitchen',
      station_id: COCINA.id,
      line_ids: [saved?.lines?.find((l) => l.station_id === COCINA.id)?.id],
    });
    // Nothing is sent again: the lines keep their one `sent` event.
    expect((saved?.events ?? []).filter((e) => e.kind === 'sent')).toHaveLength(2);
  });

  it('copies only the last send to that station, and each copy is its own job', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(first.id);
    await commands.addDish({ orderId: first.id, tableId: null }, { menuItemId: TACO.id, qty: 3 });
    await commands.sendOrder(first.id);
    jobs.length = 0;

    await commands.reprintKitchen(first.id, COCINA.id);
    await commands.reprintKitchen(first.id, COCINA.id);

    expect(jobs).toHaveLength(2);
    expect(text(jobs[0])).toContain('3 x');
    expect(text(jobs[0])).toContain(paper.kitchen.addition.toLowerCase());
    expect(jobs[0]?.id).not.toBe(jobs[1]?.id);
  });

  // TM-2272 (design 5.8): "Reimprimir comanda" on a round's header copies that round's ticket.
  it('given a round’s sent event, copies that round only, never billing or sending anything', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id, qty: 2 },
    );
    await commands.sendOrder(order.id);
    order = await commands.addDish(
      { orderId: order.id, tableId: null },
      { menuItemId: SIN_ESTACION.id, qty: 3 },
    );
    await commands.sendOrder(order.id);
    jobs.length = 0;
    const before = await readOrder(db, order.id);
    const [firstSend] = (before?.events ?? []).filter(
      (e) => e.kind === 'sent' && e.data?.station_id === COCINA.id,
    );

    expect(await commands.reprintKitchen(order.id, COCINA.id, firstSend?.id)).toEqual({ ok: true });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.ticket.copy).toBe(true);
    expect(text(jobs[0])).toContain('taco');
    expect(text(jobs[0])).not.toContain('elote');
    // The first round's own time is on the copy, and it is not an addition.
    expect(text(jobs[0])).not.toContain(paper.kitchen.addition.toLowerCase());
    const after = await readOrder(db, order.id);
    // The bill and the lines are as they were: no new line, no new `sent`.
    expect(after?.lines).toEqual(before?.lines);
    expect(after?.totals).toEqual(before?.totals);
    expect((after?.events ?? []).filter((e) => e.kind === 'sent')).toHaveLength(2);
    expect((after?.events ?? []).filter((e) => e.kind === 'reprinted')).toHaveLength(1);
  });

  it('refuses a sent event that is not a ticket of that station', async () => {
    const { driver } = printer();
    const { commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    await expect(commands.reprintKitchen(order.id, COCINA.id, id(999))).rejects.toMatchObject({
      code: 'nothing_sent',
    });
  });

  it('a copy is an addition when the earlier ticket was a dish with no station (cooked in Cocina)', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const first = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: SIN_ESTACION.id },
    );
    await commands.sendOrder(first.id);
    await commands.addDish({ orderId: first.id, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(first.id);
    jobs.length = 0;

    await commands.reprintKitchen(first.id, COCINA.id);

    expect(text(jobs[0])).toContain(paper.kitchen.addition.toLowerCase());
  });

  it('a copy that does not come out is recorded as `print_failed` and nothing else', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    state.answer = { ok: false, reason: 'paper_out' };

    expect(await commands.reprintKitchen(order.id, COCINA.id)).toEqual({
      ok: false,
      reason: 'paper_out',
    });

    const events = (await readOrder(db, order.id))?.events ?? [];
    expect(events.filter((e) => e.kind === 'reprinted')).toEqual([]);
    expect(events.find((e) => e.kind === 'print_failed')?.data).toMatchObject({
      ticket: 'kitchen',
      station_id: COCINA.id,
      reason: 'paper_out',
    });
  });

  it('refuses a station that was sent nothing, and a person who may not sell', async () => {
    const { driver } = printer();
    const { commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    // Not sent yet: there is no ticket to copy.
    await expect(commands.reprintKitchen(order.id, COCINA.id)).rejects.toMatchObject({
      code: 'nothing_sent',
    });
    await commands.sendOrder(order.id);
    await expect(commands.reprintKitchen(order.id, BARRA.id)).rejects.toMatchObject({
      code: 'nothing_sent',
    });

    const closed = await tablet(driver, ['pos.pay']);
    await expect(closed.commands.reprintKitchen(order.id, COCINA.id)).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
  });
  // #1130: a dish sent anyway because no ticket came out is copied as the order itself.
  it('a copy of a ticket that never came out says the first may be missing, and clears it', async () => {
    const { jobs, driver, state } = printer({ ok: false, reason: 'paper_out' });
    const { db, commands } = await tablet(driver);
    const order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    state.answer = { ok: true };
    jobs.length = 0;

    expect(await commands.reprintKitchen(order.id, COCINA.id)).toEqual({ ok: true });
    expect(jobs[0]?.ticket.copy).toBe(true);
    expect(text(jobs[0])).toContain(paper.kitchen.firstMayBeMissing.toLowerCase());

    // Once a copy came out, the next copy is the plain copy again.
    jobs.length = 0;
    await commands.reprintKitchen(order.id, COCINA.id);
    expect(text(jobs[0])).not.toContain(paper.kitchen.firstMayBeMissing.toLowerCase());
    expect(
      (await readOrder(db, order.id))?.events?.filter((e) => e.kind === 'reprinted'),
    ).toHaveLength(2);
  });

  it('a copy that fails does not make a printed dish owed: the next Enviar never prints it twice (#1130)', async () => {
    const { jobs, driver, state } = printer();
    const { commands } = await tablet(driver);
    let order = await commands.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    const firstId = order.lines?.[0]?.id ?? '';
    state.answer = { ok: false, reason: 'paper_out' };
    await commands.reprintKitchen(order.id, COCINA.id);
    state.answer = { ok: true };
    jobs.length = 0;
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
    await commands.sendOrder(order.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.id).not.toContain(firstId);
  });
});
