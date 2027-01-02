import type { Order, Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';
import { createOrderCommands } from './orderStore';
import { readKitchenOrders, readOrder } from './queries';

/**
 * #1811 (proposed, recommended default "pasar-a-estacion", waiter loop r47): a drink whose menu
 * slip said Cocina reaches the kitchen screen. The cook moves it to Barra: a `kitchen_moved` fact
 * (`pos.kitchen`); it leaves Cocina's ticket, shows on Barra's with its sent time and "Pasó de
 * Cocina", prints at Barra's printer, and a "Rehacer" of it goes to Barra. A dish already done is
 * not moved.
 */

const station = (n: number, name: string, kind: Station['kind']): Station => ({
  id: id(n),
  name,
  kind,
  location_id: LOCATION_ID,
  version: 1,
});
const COCINA = station(700, 'Cocina', 'kitchen');
const BARRA = station(701, 'Barra', 'bar');
const STATIONS = [COCINA, BARRA];
const TACO = { ...PASTOR, station_id: COCINA.id };
// The menu slip: a drink set to sell out of Cocina.
const CERVEZA = { ...AGUA, name: 'Cerveza Victoria', station_id: COCINA.id };
const KITCHEN = new Map([
  [ANA.id, true],
  [id(399), true],
]);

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

async function tablet(driver: PrintDriver, extra: Station[] = []) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [...STATIONS, ...extra], menu_items: [TACO, CERVEZA], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const tick = () => (clock += 1000);
  const as = (permissions: Permission[], staffId = id(399)) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId, deviceId: id(900), folioPrefix: 'A', permissions },
      tick,
      () => driver,
    );
  const waiter = as(['pos.sell', 'pos.kitchen'], ANA.id);
  let order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: CERVEZA.id, qty: 2 },
  );
  order = await waiter.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
  await waiter.sendOrder(order.id);
  const now = () => clock + 1000;
  const tickets = async (at: Station) =>
    kitchenTickets(await readKitchenOrders(db, now()), STATIONS, at.id, now(), KITCHEN);
  const listas = async (at: Station) =>
    readyTickets(await readKitchenOrders(db, now()), STATIONS, at.id, now(), KITCHEN);
  const sent = await readOrder(db, order.id);
  if (sent === null) throw new Error('the order was not saved');
  const beer = sent.lines?.find((l) => l.menu_item_id === CERVEZA.id);
  return { db, order: sent, beer: beer?.id ?? '', as, waiter, tickets, listas };
}

const kinds = (order: Order | null | undefined, kind: string) =>
  (order?.events ?? []).filter((e) => e.kind === kind);

describe('"Pasar a…" on a real tablet (#1811)', () => {
  it('the cook moves the beer from Cocina to Barra: who, when, from and to are kept', async () => {
    const { db, order, beer, as, tickets } = await tablet(printer().driver);
    const cook = as(['pos.kitchen']);
    const { eventId } = await cook.moveKitchenDish(order.id, beer, BARRA.id);

    const saved = await readOrder(db, order.id);
    const [move] = kinds(saved, 'kitchen_moved');
    expect(move?.id).toBe(eventId);
    expect(move?.by).toBe(id(399));
    expect(move?.data).toEqual({
      line_id: beer,
      from_station_id: COCINA.id,
      to_station_id: BARRA.id,
    });
    // The line itself is not rewritten: same station, same sent time.
    const line = saved?.lines?.find((l) => l.id === beer);
    expect(line?.station_id).toBe(COCINA.id);
    expect(line?.sent_at).toBe(order.lines?.find((l) => l.id === beer)?.sent_at);

    const cocina = await tickets(COCINA);
    expect(cocina.flatMap((t) => t.lines.map((l) => l.name))).toEqual(['Taco al pastor']);
    const barra = await tickets(BARRA);
    expect(barra).toHaveLength(1);
    expect(barra[0]?.lines.map((l) => l.name)).toEqual(['Cerveza Victoria']);
    expect(barra[0]?.movedFrom).toBe('Cocina');
    expect(barra[0]?.sentAt).toBe(line?.sent_at);
  });

  it('prints the moved dish at Barra, dated when it was sent, with "PASÓ DE COCINA"', async () => {
    const { jobs, driver } = printer();
    const { order, beer, as } = await tablet(driver);
    const sentJobs = jobs.length;
    const cook = as(['pos.kitchen']);
    const { eventId } = await cook.moveKitchenDish(order.id, beer, BARRA.id);
    expect(jobs).toHaveLength(sentJobs);

    const outcome = await cook.printKitchenMove(order.id, eventId ?? '');

    expect(outcome).toEqual({ ok: true });
    const job = jobs.at(-1);
    expect(job?.stationId).toBe(BARRA.id);
    const text = JSON.stringify(job?.ticket.blocks ?? []);
    expect(text).toContain('PASÓ DE COCINA');
    expect(text).toContain('Cerveza Victoria');
    expect(text).not.toContain('Taco al pastor');
  });

  it('Deshacer moves it back: nothing prints for the move and Cocina has it again', async () => {
    const { jobs, driver } = printer();
    const { order, beer, as, tickets } = await tablet(driver);
    const cook = as(['pos.kitchen']);
    const { eventId } = await cook.moveKitchenDish(order.id, beer, BARRA.id);
    await cook.moveKitchenDish(order.id, beer, COCINA.id);
    const before = jobs.length;

    expect(await cook.printKitchenMove(order.id, eventId ?? '')).toBeNull();
    expect(jobs).toHaveLength(before);
    expect(await tickets(BARRA)).toEqual([]);
    const cocina = await tickets(COCINA);
    expect(cocina.flatMap((t) => t.lines.map((l) => l.name)).sort()).toEqual([
      'Cerveza Victoria',
      'Taco al pastor',
    ]);
  });

  it('a dish already done is not moved, and says why', async () => {
    const { db, order, beer, as } = await tablet(printer().driver);
    const cook = as(['pos.kitchen']);
    await cook.markKitchenReady(order.id, COCINA.id, [beer]);

    await expect(cook.moveKitchenDish(order.id, beer, BARRA.id)).rejects.toMatchObject({
      code: 'dish_ready',
    });
    expect(kinds(await readOrder(db, order.id), 'kitchen_moved')).toHaveLength(0);
  });

  it('a person without pos.kitchen cannot move a dish here either', async () => {
    const { order, beer, as } = await tablet(printer().driver);
    const cashier = as(['pos.pay']);
    await expect(cashier.moveKitchenDish(order.id, beer, BARRA.id)).rejects.toMatchObject({
      code: 'kitchen_permission_missing',
    });
  });

  it("Barra's Listo clears it from Barra and lists it on Barra's Listas, not Cocina's", async () => {
    const { order, beer, as, tickets, listas } = await tablet(printer().driver);
    const cook = as(['pos.kitchen']);
    await cook.moveKitchenDish(order.id, beer, BARRA.id);
    await cook.markKitchenReady(order.id, BARRA.id, [beer]);

    expect(await tickets(BARRA)).toEqual([]);
    expect((await listas(BARRA)).flatMap((r) => r.lines.map((l) => l.name))).toEqual([
      'Cerveza Victoria',
    ]);
    expect(await listas(COCINA)).toEqual([]);
  });

  it("a moved dish carries its table's allergy to Barra, on its ticket and on Barra's Listas (#1775)", async () => {
    const { order, beer, as, waiter, tickets, listas } = await tablet(printer().driver);
    await waiter.markTableAllergy(order.id, { allergens: ['peanut'], other: null });
    const cook = as(['pos.kitchen']);
    await cook.moveKitchenDish(order.id, beer, BARRA.id);

    const [moved] = await tickets(BARRA);
    expect(moved?.lines.map((l) => l.allergy)).toEqual(['Cacahuate']);
    expect(moved?.allergyLineIds).toEqual([beer]);
    expect(moved?.tableAllergyIds).toHaveLength(1);

    await cook.markKitchenReady(order.id, BARRA.id, [beer]);
    const [done] = await listas(BARRA);
    expect(done?.lines.map((l) => l.allergy)).toEqual(['Cacahuate']);
  });

  it('a dish moved to a station this tablet no longer has shows at Cocina, and its Listo there clears it', async () => {
    const POSTRES = station(702, 'Postres', 'kitchen');
    const { jobs, driver } = printer();
    const { db, order, beer, as } = await tablet(driver, [POSTRES]);
    const cook = as(['pos.kitchen']);
    const { eventId } = await cook.moveKitchenDish(order.id, beer, POSTRES.id);
    // Postres is archived: the next snapshot no longer has it.
    await applySnapshot(
      db,
      snapshotOf({ stations: STATIONS, menu_items: [TACO, CERVEZA], staff: [ANA] }),
    );
    let clock = Date.parse('2026-12-16T18:10:00Z');
    const now = () => (clock += 1000);
    const cocina = async () =>
      kitchenTickets(await readKitchenOrders(db, now()), STATIONS, COCINA.id, now(), KITCHEN);
    const moved = (await cocina()).find((t) => t.movedFrom !== null);
    expect(moved?.lines.map((l) => l.name)).toEqual(['Cerveza Victoria']);
    // Its Listo names the station the move names, the one the server counts for a moved dish.
    expect(moved?.stationId).toBe(POSTRES.id);

    expect(await cook.printKitchenMove(order.id, eventId ?? '')).toEqual({ ok: true });
    expect(jobs.at(-1)?.stationId).toBe(COCINA.id);
    await cook.markKitchenReady(order.id, moved?.stationId ?? '', [beer]);

    expect((await cocina()).flatMap((t) => t.lines.map((l) => l.name))).toEqual(['Taco al pastor']);
    // Cocina's Listas has it once, as its own row, not also on the row of the ticket it left.
    const listas = readyTickets(
      await readKitchenOrders(db, now()),
      STATIONS,
      COCINA.id,
      now(),
      KITCHEN,
    );
    expect(listas.flatMap((r) => r.lines.map((l) => l.name))).toEqual(['Cerveza Victoria']);
  });

  it('a Rehacer of the moved beer goes to Barra', async () => {
    const { jobs, driver } = printer();
    const { db, order, beer, as, waiter } = await tablet(driver);
    await as(['pos.kitchen']).moveKitchenDish(order.id, beer, BARRA.id);

    await waiter.remakeDish(order.id, beer, { note: null, reasonCode: null });

    const [remake] = kinds(await readOrder(db, order.id), 'line_remade');
    expect(remake?.data?.station_id).toBe(BARRA.id);
    expect(jobs.at(-1)?.stationId).toBe(BARRA.id);
  });
});
