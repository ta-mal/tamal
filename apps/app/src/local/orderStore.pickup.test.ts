import type { Station } from '@tamal/api-client';
import { composeTicket, ticketToText } from '@tamal/escpos';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readOrder } from './queries';
import { readOwed } from './pickupOwed';

// #1649: a take-out for later: Enviar marks the dishes sent and prints nothing; the ticket comes
// out when this tablet is told, and says when the guest comes.

const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const START = Date.parse('2026-12-16T18:00:00Z');
const PICKUP = '2026-12-16T19:40:00.000Z';

// The owed list lives in the tablet's storage: each test gets its own.
const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => kept.set(k, v),
      removeItem: (k: string) => kept.delete(k),
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA], menu_items: [TACO, AGUA], staff: [ANA] }),
  );
  let clock = START;
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve({ ok: true });
    },
  };
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions: ['pos.sell'] },
    () => (clock += 1000),
    () => driver,
  );
  // The tablet's own entry for the scheduled tickets: nobody logged in, no permission at all.
  const device = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: 'device', deviceId: id(900), folioPrefix: '', permissions: [] },
    () => (clock += 1000),
    () => driver,
  );
  const at = (ms: number) => {
    clock = ms;
  };
  /** What the server's answer does: puts the pickup time on its own clock (`pickup_due_at`). */
  const answered = async (orderId: string, due: string) => {
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = json_set(doc, '$.pickup_due_at', ?) WHERE id = ?`,
        params: [due, orderId],
      },
    ]);
  };
  return { db, commands, device, jobs, at, answered };
}

const paper = (job: PrintJob | undefined) =>
  job === undefined
    ? ''
    : ticketToText(composeTicket(job.ticket, { columns: 48, codePage: 'cp850' })).join('\n');

describe('a take-out for later at Enviar (#1649)', () => {
  it('marks the dishes sent, prints nothing, and says it is scheduled', async () => {
    const { db, commands, jobs } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    const result = await commands.sendOrder(open.id);
    expect(jobs).toHaveLength(0);
    expect(result.held?.text).toMatch(/^Programado para las 13:40/);
    const saved = await readOrder(db, open.id);
    expect((saved?.lines ?? []).every((line) => line.sent_at != null)).toBe(true);
    expect((saved?.events ?? []).filter((e) => e.kind === 'sent')).toHaveLength(1);
  });

  it('stays off Cocina until "Mandar ya", then prints with RECOGE on the ticket', async () => {
    const { db, commands, jobs } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    const eventId = (await readOrder(db, open.id))?.events?.find((e) => e.kind === 'sent')?.id;
    const listed = async () =>
      kitchenTickets(
        await readKitchenOrders(db, START + 5000),
        [COCINA],
        COCINA.id,
        START + 5000,
        new Map([[ANA.id, true]]),
        new Set(),
        new Set(),
        START + 5000,
      );
    expect(await listed()).toHaveLength(0);

    await commands.fireKitchen(open.id);
    expect(await listed()).toHaveLength(1);
    const outcome = await commands.printHeldKitchenForDevice(open.id, eventId ?? '');
    expect(outcome).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    expect(paper(jobs[0])).toContain('RECOGE 13:40');
    expect(readOwed().has(eventId ?? '')).toBe(false);
  });

  it('a dish remade between the end of the hold and its print is not printed again (#1673)', async () => {
    const { db, commands, jobs } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    const order = await readOrder(db, open.id);
    const eventId = order?.events?.find((e) => e.kind === 'sent')?.id ?? '';
    const lineId = order?.lines?.[0]?.id ?? '';
    // "Mandar ya" from another tablet: the hold is over before this one printed the ticket, and
    // "Rehacer" is offered again. Its REHACER carries the dish ("REEMPLAZA al anterior").
    await commands.fireKitchen(open.id);
    await commands.remakeDish(open.id, lineId, { note: 'Sin cebolla', reasonCode: null });
    expect(jobs).toHaveLength(1);
    // The held ticket then has nothing left to print: the dish would be cooked twice.
    expect(await commands.printHeldKitchenForDevice(open.id, eventId)).toBeNull();
    expect(jobs).toHaveLength(1);
    expect(readOwed().has(eventId)).toBe(false);
  });

  it('the device prints a held ticket with nobody logged in, and a person still needs to sell', async () => {
    const { db, commands, device, jobs } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    const eventId = (await readOrder(db, open.id))?.events?.find((e) => e.kind === 'sent')?.id;
    await expect(device.fireKitchen(open.id)).rejects.toThrow();
    // Still held: the device prints nothing yet, and the ticket stays owed.
    expect(await device.printHeldKitchenForDevice(open.id, eventId ?? '')).toBeNull();
    expect(readOwed().has(eventId ?? '')).toBe(true);
    await commands.fireKitchen(open.id);
    expect(await device.printHeldKitchenForDevice(open.id, eventId ?? '')).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    // Once printed it is no longer owed: a second call prints nothing.
    expect(await device.printHeldKitchenForDevice(open.id, eventId ?? '')).toBeNull();
    expect(jobs).toHaveLength(1);
  });

  it('the device never prints a cancelled take-out or one another tablet sent', async () => {
    const { db, commands, device, jobs } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    await commands.fireKitchen(open.id);
    const sent = (await readOrder(db, open.id))?.events?.find((e) => e.kind === 'sent');
    expect(sent).toBeDefined();
    const eventId = sent?.id ?? '';
    // Another tablet's device entry: the ticket is the sending tablet's to print.
    const other = createOrderCommands(
      () => Promise.resolve(db),
      { staffId: 'device', deviceId: id(901), folioPrefix: '', permissions: [] },
      () => START,
      () => ({ print: () => Promise.resolve({ ok: true }) }),
    );
    expect(await other.printHeldKitchenForDevice(open.id, eventId)).toBeNull();
    // Cancelled (as a sync from another tablet would leave it): never printed.
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = json_set(doc, '$.status', 'cancelled') WHERE id = ?`,
        params: [open.id],
      },
    ]);
    expect(await device.printHeldKitchenForDevice(open.id, eventId)).toBeNull();
    expect(jobs).toHaveLength(0);
  });

  it('a new pickup time on an order that already fired by time keeps it in the kitchen', async () => {
    const { db, commands, at, answered } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    await answered(open.id, PICKUP);
    // Ten minutes before the guest: the fire time (15 before) has passed.
    at(Date.parse(PICKUP) - 10 * 60_000);
    await commands.setPickup(open.id, '2026-12-16T20:40:00.000Z');
    const after = await readOrder(db, open.id);
    expect(after?.pickup_due_at).toBeNull();
    expect((after?.events ?? []).filter((e) => e.kind === 'kitchen_fired')).toHaveLength(1);
    // To "Ahora" too.
    await commands.setPickup(open.id, null);
    const now = await readOrder(db, open.id);
    expect((now?.events ?? []).filter((e) => e.kind === 'kitchen_fired')).toHaveLength(1);
  });

  it('a take-out sent "Ahora" and then given a pickup time stays in the kitchen', async () => {
    const { db, commands } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(open.id);
    await commands.setPickup(open.id, PICKUP);
    const after = await readOrder(db, open.id);
    expect(after?.pickup_at).toBe(PICKUP);
    expect((after?.events ?? []).filter((e) => e.kind === 'kitchen_fired')).toHaveLength(1);
    // Dated now, so the server proves it against the PIN session of whoever set the time.
    const fired = (after?.events ?? []).find((e) => e.kind === 'kitchen_fired');
    const sent = (after?.events ?? []).find((e) => e.kind === 'sent');
    expect(Date.parse(fired?.at ?? '')).toBeGreaterThan(Date.parse(sent?.at ?? ''));
  });

  it('a take-out whose sent dishes were all cancelled is held again by a pickup time', async () => {
    const { db, commands } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(open.id);
    const line = (await readOrder(db, open.id))?.lines?.[0]?.id ?? '';
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = json_set(doc, '$.lines[0].void', json(?)) WHERE id = ?`,
        params: [JSON.stringify({ reason_code: 'error', at: PICKUP }), open.id],
      },
    ]);
    expect((await readOrder(db, open.id))?.lines?.find((l) => l.id === line)?.void).not.toBeNull();
    await commands.setPickup(open.id, PICKUP);
    const after = await readOrder(db, open.id);
    expect((after?.events ?? []).some((e) => e.kind === 'kitchen_fired')).toBe(false);
  });

  it('a new pickup time on a still held order adds no "Mandar ya"', async () => {
    const { db, commands, answered } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    await answered(open.id, PICKUP);
    await commands.setPickup(open.id, '2026-12-16T20:40:00.000Z');
    const after = await readOrder(db, open.id);
    expect((after?.events ?? []).some((e) => e.kind === 'kitchen_fired')).toBe(false);
  });

  it('an order cancelled while held never shows its tickets at the fire time', async () => {
    const { db, commands, answered } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    await answered(open.id, PICKUP);
    const held = await readOrder(db, open.id);
    if (held === null) throw new Error('order missing');
    const listed = (order: typeof held) =>
      kitchenTickets(
        [order],
        [COCINA],
        COCINA.id,
        Date.parse(PICKUP),
        new Map([[ANA.id, true]]),
        new Set(),
        new Set(),
        Date.parse(PICKUP),
      );
    const cancelledAt = new Date(START + 60_000).toISOString();
    const cancelled = { ...held, status: 'cancelled', cancelled_at: cancelledAt } as typeof held;
    expect(listed(cancelled)).toHaveLength(0);
    // Cancelled after a "Mandar ya": the cook has it, struck out.
    const fired = await commands.fireKitchen(open.id);
    const firedThenCancelled = {
      ...fired,
      status: 'cancelled',
      cancelled_at: new Date(Date.parse(PICKUP)).toISOString(),
    } as typeof held;
    expect(listed(firedThenCancelled)).toHaveLength(1);
  });

  it('an order with no pickup time sends and prints as always', async () => {
    const { commands, jobs } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    const result = await commands.sendOrder(open.id);
    expect(result.held).toBeUndefined();
    expect(jobs).toHaveLength(1);
    expect(paper(jobs[0])).not.toContain('RECOGE');
  });
});
