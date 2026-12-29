import type { Station } from '@tamal/api-client';
import type { Permission } from '@tamal/api-client';
import { tableAllergyCorrectionsOf, tableAllergyOf } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PinKeys } from '../pin/pinCrypto';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { kitchenTickets } from './kitchenDocs';
import { readKitchenOrders, readOrder } from './queries';

// TM-2089 (proposed, recommended default, waiter loop r111): taking a table's allergy off. Before
// Enviar a waiter does it alone; after, a manager's PIN, and every station that got a dish
// gets a correction slip.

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

async function marked(commands: Awaited<ReturnType<typeof tablet>>['commands']) {
  let order = await commands.addDish({ orderId: null, tableId: id(401) }, { menuItemId: TACO.id });
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  return commands.markTableAllergy(order.id, { allergens: ['tree_nuts'], other: null });
}

describe('clearTableAllergy (TM-2089)', () => {
  it('before Enviar takes it off with no approval and prints nothing', async () => {
    const { jobs, driver } = printer();
    const { commands } = await tablet(driver);
    const order = await marked(commands);
    const after = await commands.clearTableAllergy(order.id, {
      allergens: ['tree_nuts'],
      others: [],
    });
    expect(tableAllergyOf(after)).toBeNull();
    expect(jobs).toHaveLength(0);
  });

  it('after Enviar refuses without a manager, and the allergy stays', async () => {
    const { driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await marked(commands);
    await commands.sendOrder(order.id);
    await expect(
      commands.clearTableAllergy(order.id, { allergens: ['tree_nuts'], others: [] }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
    expect(tableAllergyOf((await readOrder(db, order.id)) ?? order)?.allergens).toEqual([
      'tree_nuts',
    ]);
  });

  it('after Enviar with a manager saves a correction and prints a slip at each station that got a dish', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const order = await marked(commands);
    await commands.sendOrder(order.id);
    jobs.length = 0;
    const after = await commands.clearTableAllergy(
      order.id,
      { allergens: ['tree_nuts'], others: [] },
      { staffId: VOID_MANAGER.id, keys: keys() },
    );
    const clear = after.events?.at(-1);
    expect(clear?.kind).toBe('table_allergy_cleared');
    expect(clear?.authorized_by).toBe(VOID_MANAGER.id);
    expect(clear?.authorization_proof).toBeTruthy();
    expect(tableAllergyOf(after)).toBeNull();
    expect(tableAllergyCorrectionsOf(after).allergens).toEqual(['tree_nuts']);
    // Cocina's tickets say so too, quietly, and no red bar is left.
    const now = Date.parse('2026-12-29T18:00:00Z') + 600_000;
    const cooks = kitchenTickets(
      await readKitchenOrders(db, now),
      [COCINA],
      COCINA.id,
      now,
      new Map([[ANA.id, true]]),
    );
    expect(cooks[0]?.allergyCorrection).toEqual(['Nueces']);
    expect(cooks[0]?.lines.every((l) => l.allergy === null)).toBe(true);
    expect(jobs.map((j) => j.stationName).sort()).toEqual(['Barra', 'Cocina']);
    expect(jobs[0]?.id).toContain(`:allergy-clear:${clear?.id ?? ''}`);
    expect(JSON.stringify(jobs[0]?.ticket.blocks)).toContain('SIN ALERGIA A NUECES');
    expect(JSON.stringify(jobs[0]?.ticket.blocks)).toContain('Marisol');
    expect(((await readOrder(db, order.id)) ?? order).events?.at(-1)?.kind).toBe(
      'table_allergy_cleared',
    );
  });

  it('a slip that did not come out is print_failed naming the clear; no printer records nothing', async () => {
    const failing = printer({ ok: false, reason: 'offline' });
    const a = await tablet(failing.driver);
    const first = await marked(a.commands);
    await a.commands.sendOrder(first.id);
    const done = await a.commands.clearTableAllergy(
      first.id,
      { allergens: ['tree_nuts'], others: [] },
      { staffId: VOID_MANAGER.id, keys: keys() },
    );
    const clearId = done.events?.find((e) => e.kind === 'table_allergy_cleared')?.id;
    const failed = (await readOrder(a.db, done.id))?.events?.filter(
      (e) => e.kind === 'print_failed' && e.data?.allergy_clear_id !== undefined,
    );
    expect(failed).toHaveLength(2);
    expect(failed?.every((e) => e.data?.allergy_clear_id === clearId)).toBe(true);

    const none = printer({ ok: false, reason: 'no_printer' });
    const b = await tablet(none.driver);
    const second = await marked(b.commands);
    await b.commands.sendOrder(second.id);
    await b.commands.clearTableAllergy(
      second.id,
      { allergens: ['tree_nuts'], others: [] },
      { staffId: VOID_MANAGER.id, keys: keys() },
    );
    const events = (await readOrder(b.db, second.id))?.events ?? [];
    expect(events.some((e) => e.data?.allergy_clear_id !== undefined)).toBe(false);
  });
});
