import type { Order, Permission, Station } from '@tamal/api-client';
import { tableAllergyCorrectionsOf, tableAllergyOf } from '@tamal/tickets';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PinKeys } from '../pin/pinCrypto';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { readAllergyOwed } from './allergyClearOwed';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readOrder } from './queries';

// TM-2089 (proposed, recommended default, waiter loop r111): taking a table's allergy off. Before
// Enviar a waiter does it alone. After, a manager's PIN (always, one who holds pos.void too); the
// clear takes no effect on this tablet until the server answers it, and then every station that
// got a dish gets one correction slip.

const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(710, 'Cocina', 'kitchen');
const BARRA = station(711, 'Barra', 'bar');
const TACO = { ...PASTOR, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };
const keys = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const NUTS = { allergens: ['tree_nuts'], others: [] };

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

function printer(answer: PrintOutcome = { ok: true }) {
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(answer);
    },
  };
  return { jobs, driver };
}

async function tablet(driver: PrintDriver, permissions: Permission[] = ['pos.sell']) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA, BARRA],
      menu_items: [TACO, BEBIDA],
      staff: [ANA, VOID_MANAGER],
    }),
  );
  let clock = Date.parse('2026-12-29T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions },
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands };
}
type Tablet = Awaited<ReturnType<typeof tablet>>;

async function marked(commands: Tablet['commands']) {
  let order = await commands.addDish({ orderId: null, tableId: id(401) }, { menuItemId: TACO.id });
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  return commands.markTableAllergy(order.id, { allergens: ['tree_nuts'], other: null });
}

/** The server answered the push: its copy comes back with the clear's mark off (it counts). */
async function serverAnswers(db: Tablet['db'], orderId: string, eventId: string): Promise<Order> {
  const order = await readOrder(db, orderId);
  if (order === null) throw new Error('no order');
  const answered: Order = {
    ...order,
    events: (order.events ?? []).map((e) => (e.id === eventId ? { ...e, unproven: false } : e)),
  };
  await db.batch([
    {
      sql: `INSERT OR REPLACE INTO pos_order (id, status, table_id, doc) VALUES (?, ?, ?, ?)`,
      params: [answered.id, answered.status, answered.table_id ?? null, JSON.stringify(answered)],
    },
  ]);
  return answered;
}

async function sentAndCleared(t: Tablet, jobs: PrintJob[] = []) {
  const order = await marked(t.commands);
  await t.commands.sendOrder(order.id);
  // The dishes' own tickets are not the slips under test.
  jobs.length = 0;
  const after = await t.commands.clearTableAllergy(order.id, NUTS, {
    staffId: VOID_MANAGER.id,
    keys: keys(),
  });
  return { order, after, clearId: after.events?.at(-1)?.id ?? '' };
}

describe('clearTableAllergy (TM-2089)', () => {
  it('before Enviar takes it off with no approval and prints nothing', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const order = await marked(commands);
    const after = await commands.clearTableAllergy(order.id, NUTS);
    expect(tableAllergyOf(after)).toBeNull();
    expect(jobs).toHaveLength(0);
  });

  it('after Enviar always asks the manager, one who holds pos.void herself too', async () => {
    const { driver } = printer();
    const { db, commands } = await tablet(driver, ['pos.sell', 'pos.void']);
    const order = await marked(commands);
    await commands.sendOrder(order.id);
    await expect(commands.clearTableAllergy(order.id, NUTS)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    expect(tableAllergyOf((await readOrder(db, order.id)) ?? order)?.allergens).toEqual([
      'tree_nuts',
    ]);
  });

  it('after Enviar the clear waits for the server: nothing changes here, nothing prints, it is owed', async () => {
    const { jobs, driver } = printer();
    const { after, clearId } = await sentAndCleared(await tablet(driver), jobs);
    expect(after.events?.at(-1)).toMatchObject({
      kind: 'table_allergy_cleared',
      authorized_by: VOID_MANAGER.id,
      unproven: true,
    });
    expect(after.events?.at(-1)?.authorization_proof).toBeTruthy();
    expect(tableAllergyOf(after)?.allergens).toEqual(['tree_nuts']);
    expect(tableAllergyCorrectionsOf(after).allergens).toEqual([]);
    expect(jobs).toHaveLength(0);
    expect(readAllergyOwed().has(clearId)).toBe(true);
  });

  it('once the server answered, one slip per station that got a dish, once', async () => {
    const { jobs, driver } = printer();
    const t = await tablet(driver);
    const { order, clearId } = await sentAndCleared(t, jobs);
    // Still pending: the device's own entry prints nothing and the slip stays owed.
    await t.commands.printAllergyClearForDevice(order.id, clearId);
    expect(jobs).toHaveLength(0);
    expect(readAllergyOwed().has(clearId)).toBe(true);

    const answered = await serverAnswers(t.db, order.id, clearId);
    expect(tableAllergyOf(answered)).toBeNull();
    const now = Date.parse('2026-12-29T18:00:00Z') + 600_000;
    const cooks = kitchenTickets(
      await readKitchenOrders(t.db, now),
      [COCINA],
      COCINA.id,
      now,
      new Map([[ANA.id, true]]),
    );
    expect(cooks[0]?.allergyCorrection).toEqual(['Nueces']);
    expect(cooks[0]?.lines.every((l) => l.allergy === null)).toBe(true);

    await t.commands.printAllergyClearForDevice(order.id, clearId);
    expect(jobs.map((j) => j.stationName).sort()).toEqual(['Barra', 'Cocina']);
    expect(jobs[0]?.id).toContain(`:allergy-clear:${clearId}`);
    expect(JSON.stringify(jobs[0]?.ticket.blocks)).toContain('SIN ALERGIA A NUECES');
    expect(JSON.stringify(jobs[0]?.ticket.blocks)).toContain('Marisol');
    expect(readAllergyOwed().has(clearId)).toBe(false);
    await t.commands.printAllergyClearForDevice(order.id, clearId);
    expect(jobs).toHaveLength(2);
  });

  it('an allergen another mark the clear did not name still shows never prints as SIN ALERGIA', async () => {
    const { jobs, driver } = printer();
    const t = await tablet(driver);
    const { order, clearId } = await sentAndCleared(t, jobs);
    await serverAnswers(t.db, order.id, clearId);
    // Another tablet marks Nueces again: a mark the clear never named.
    await t.commands.markTableAllergy(order.id, { allergens: ['tree_nuts'], other: null });
    await t.commands.printAllergyClearForDevice(order.id, clearId);
    expect(jobs).toHaveLength(0);
    expect(JSON.stringify(jobs)).not.toContain('NUECES');
  });

  it('a slip that did not come out is print_failed naming the clear; no printer records nothing', async () => {
    const failing = printer({ ok: false, reason: 'offline' });
    const a = await tablet(failing.driver);
    const first = await sentAndCleared(a);
    await serverAnswers(a.db, first.order.id, first.clearId);
    await a.commands.printAllergyClearForDevice(first.order.id, first.clearId);
    const failed = (await readOrder(a.db, first.order.id))?.events?.filter(
      (e) => e.kind === 'print_failed' && e.data?.allergy_clear_id !== undefined,
    );
    expect(failed).toHaveLength(2);
    expect(failed?.every((e) => e.data?.allergy_clear_id === first.clearId)).toBe(true);

    const none = printer({ ok: false, reason: 'no_printer' });
    const b = await tablet(none.driver);
    const second = await sentAndCleared(b);
    await serverAnswers(b.db, second.order.id, second.clearId);
    await b.commands.printAllergyClearForDevice(second.order.id, second.clearId);
    const events = (await readOrder(b.db, second.order.id))?.events ?? [];
    expect(events.some((e) => e.data?.allergy_clear_id !== undefined)).toBe(false);
  });
});
