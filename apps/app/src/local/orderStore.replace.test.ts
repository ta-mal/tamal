import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { servedTargets } from '../modules/pos/floor/kitchenWait';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';
import { createOrderCommands } from './orderStore';
import { readKitchenStaff, readOrder } from './queries';

// #1673 (proposed, recommended default, waiter loop r22): "Rehacer" on a dish whose ticket is
// still open in Cocina replaces it. The old dish shows struck, "REEMPLAZADO · ver REHACER", and
// leaves the pending list; the REHACER carries the change and says "REEMPLAZA al anterior", on
// paper too. After the dish's "Listo" it is a REHACER of its own, as before (#1597).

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
const GRINGA_C = { ...GRINGA, station_id: COCINA.id };
const BEBIDA = { ...AGUA, station_id: BARRA.id };
// Five minutes after the orders: within Listas' 15 minutes.
const NOW = Date.parse('2026-12-16T18:05:00Z');
const PERMS: Permission[] = ['pos.sell', 'pos.pay', 'pos.kitchen'];
// Ana sells and cooks: the staff list gives her `pos.kitchen`, so her "Listo" counts.
const COOK_ANA = { ...ANA, permissions: ['pos.sell', 'pos.kitchen'] as Permission[] };

async function tablet() {
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve({ ok: true });
    },
  };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: STATIONS, menu_items: [TACO, GRINGA_C, BEBIDA], staff: [COOK_ANA] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions: PERMS },
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands, jobs };
}

type Tablet = Awaited<ReturnType<typeof tablet>>;

/** Mesa 2: a Gringa (and a taco when `withTaco`) to Cocina and a water to Barra, sent. */
async function sentTable({ db, commands }: Tablet, withTaco: boolean) {
  let order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: GRINGA_C.id },
  );
  if (withTaco) {
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
  }
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  await commands.sendOrder(order.id);
  const saved = await readOrder(db, order.id);
  if (saved === null) throw new Error('the order was not saved');
  const gringa = saved.lines?.find((l) => l.menu_item_id === GRINGA_C.id)?.id ?? '';
  const taco = saved.lines?.find((l) => l.menu_item_id === TACO.id)?.id ?? '';
  return { orderId: saved.id, gringa, taco };
}

async function wall({ db }: Tablet, orderId: string) {
  const order = await readOrder(db, orderId);
  const orders = order === null ? [] : [order];
  const kitchen = await readKitchenStaff(db);
  return {
    pending: kitchenTickets(orders, STATIONS, COCINA.id, NOW, kitchen),
    listas: readyTickets(orders, STATIONS, COCINA.id, NOW, kitchen),
  };
}

async function remake(t: Tablet, orderId: string, lineId: string, note: string) {
  t.jobs.length = 0;
  const { order } = await t.commands.remakeDish(orderId, lineId, { note, reasonCode: null });
  const event = (order.events ?? []).filter((e) => e.kind === 'line_remade').at(-1);
  return { event, paper: JSON.stringify(t.jobs[0]?.ticket.blocks ?? []) };
}

describe('Rehacer on a dish still open in Cocina replaces its ticket (#1673)', () => {
  it('strikes the dish on its ticket, the rest stays to cook, and the REHACER says so', async () => {
    const t = await tablet();
    const { orderId, gringa, taco } = await sentTable(t, true);

    const { event, paper } = await remake(t, orderId, gringa, 'Sin cebolla');

    expect(event?.data).toEqual({ line_id: gringa, station_id: COCINA.id });
    expect(paper).toContain('REEMPLAZA al anterior');
    expect(paper).toContain('CAMBIO: SIN CEBOLLA');
    const { pending } = await wall(t, orderId);
    expect(pending).toHaveLength(2);
    const [first, redo] = pending;
    expect(first?.lineIds).toEqual([taco]);
    expect(first?.lines.map((l) => [l.id, l.replaced])).toEqual([
      [gringa, true],
      [taco, false],
    ]);
    expect(redo?.remakeIds).toEqual([event?.id]);
    expect(redo?.remake).toEqual({
      change: 'Sin cebolla',
      reason: null,
      replaces: true,
      cancelled: false,
    });

    // "Listo" on the first ticket names only the taco: the Gringa stays replaced.
    await t.commands.markKitchenReady(orderId, COCINA.id, first?.lineIds ?? []);
    const after = await wall(t, orderId);
    expect(after.pending.map((x) => x.remakeIds)).toEqual([[event?.id]]);
    expect(after.pending[0]?.remake?.replaces).toBe(true);
  });

  it('a ticket with nothing left to cook leaves the pending list for Listas, struck', async () => {
    const t = await tablet();
    const { orderId, gringa } = await sentTable(t, false);

    const { event } = await remake(t, orderId, gringa, 'Sin cebolla');

    const { pending, listas } = await wall(t, orderId);
    expect(pending.map((x) => x.remakeIds)).toEqual([[event?.id]]);
    expect(listas).toHaveLength(1);
    expect(listas[0]).toMatchObject({ replaced: true, eventIds: [], remake: false });
    expect(listas[0]?.lines.map((l) => [l.id, l.replaced])).toEqual([[gringa, true]]);
  });

  it('after the dish was marked Listo it is a REHACER of its own, as before', async () => {
    const t = await tablet();
    const { orderId, gringa } = await sentTable(t, false);
    const [first] = (await wall(t, orderId)).pending;
    await t.commands.markKitchenReady(orderId, COCINA.id, first?.lineIds ?? []);

    const { paper } = await remake(t, orderId, gringa, 'Sin cebolla');

    expect(paper).not.toContain('REEMPLAZA');
    const { pending, listas } = await wall(t, orderId);
    expect(pending.map((x) => x.remake)).toEqual([
      { change: 'Sin cebolla', reason: null, replaces: false, cancelled: false },
    ]);
    expect(listas.map((x) => [x.replaced, x.lines.map((l) => l.replaced)])).toEqual([
      [false, [false]],
    ]);
  });

  it('after Volver a cocina the dish is open again, so the Rehacer replaces it', async () => {
    const t = await tablet();
    const { orderId, gringa } = await sentTable(t, false);
    const [first] = (await wall(t, orderId)).pending;
    await t.commands.markKitchenReady(orderId, COCINA.id, first?.lineIds ?? []);
    const [row] = (await wall(t, orderId)).listas;
    await t.commands.recallKitchenReady(orderId, COCINA.id, row?.eventIds ?? []);

    const { paper } = await remake(t, orderId, gringa, 'Sin cebolla');

    expect(paper).toContain('REEMPLAZA al anterior');
    const { pending } = await wall(t, orderId);
    expect(pending.map((x) => x.remake?.replaces)).toEqual([true]);
  });

  it('a second Rehacer names the first REHACER, which leaves the pending list', async () => {
    const t = await tablet();
    const { orderId, gringa } = await sentTable(t, false);
    const one = await remake(t, orderId, gringa, 'Sin cebolla');

    const two = await remake(t, orderId, gringa, 'Sin cebolla ni queso');

    expect(two.event?.data).toEqual({
      line_id: gringa,
      station_id: COCINA.id,
      replaces: one.event?.id,
    });
    expect(two.paper).toContain('REEMPLAZA al anterior');
    const { pending, listas } = await wall(t, orderId);
    expect(pending.map((x) => [x.remakeIds, x.remake?.change])).toEqual([
      [[two.event?.id], 'Sin cebolla ni queso'],
    ]);
    expect(listas.map((x) => [x.remake, x.replaced]).sort()).toEqual([
      [false, true],
      [true, true],
    ]);
  });
});

describe('a Rehacer of a dish already served is a REHACER of its own (#1685)', () => {
  it('served with no Listo (as a bar serves its drinks): no REEMPLAZA, the first ticket stays', async () => {
    const t = await tablet();
    const { orderId, gringa } = await sentTable(t, false);
    await t.commands.markServed(orderId, [gringa]);

    const { paper } = await remake(t, orderId, gringa, 'Sin cebolla');

    expect(paper).not.toContain('REEMPLAZA');
    const { pending } = await wall(t, orderId);
    expect(pending.map((x) => [x.remakeIds.length, x.remake?.replaces ?? null])).toEqual([
      [0, null],
      [1, false],
    ]);
  });

  it('serving the REHACER that replaced the dish keeps the first ticket replaced', async () => {
    const t = await tablet();
    const { orderId, gringa } = await sentTable(t, false);
    const one = await remake(t, orderId, gringa, 'Sin cebolla');
    await t.commands.markKitchenReady(orderId, COCINA.id, [], [one.event?.id ?? '']);
    const order = await readOrder(t.db, orderId);
    const kitchen = await readKitchenStaff(t.db);
    const targets = servedTargets(order === null ? [] : [order], NOW, STATIONS, kitchen);
    expect(targets).toEqual([{ orderId, lineIds: [gringa], remakeIds: [one.event?.id] }]);
    for (const x of targets) await t.commands.markServed(x.orderId, x.lineIds, NOW, x.remakeIds);
    const saved = await readOrder(t.db, orderId);
    expect(saved?.events?.filter((e) => e.kind === 'served').map((e) => e.data)).toEqual([
      { line_ids: [gringa], remake_ids: [one.event?.id] },
    ]);
    const { pending, listas } = await wall(t, orderId);
    expect(pending).toHaveLength(0);
    expect(listas.filter((x) => x.replaced && !x.remake)).toHaveLength(1);

    // Another Rehacer after it went to the table: a REHACER of its own.
    const two = await remake(t, orderId, gringa, 'Sin queso');
    expect(two.paper).not.toContain('REEMPLAZA');
    expect((await wall(t, orderId)).pending.map((x) => x.remake?.replaces)).toEqual([false]);
  });
});
