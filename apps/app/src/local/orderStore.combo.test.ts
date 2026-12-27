import {
  centavos,
  type ModifierGroup,
  type Order,
  type OrderLine,
  type Station,
} from '@tamal/api-client';
import { paper } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { kitchenWaitOf } from '../modules/pos/floor/kitchenWait';
import * as remakeSheet from '../modules/pos/order/RemakeSheet';
import { sendTargets } from '../modules/pos/stationNames';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { owedPartsOf, partLine } from './comboParts';
import { ANA, id, item, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { readyTickets } from './kitchenListas';
import { readyLineIds } from './kitchenRecall';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): a kids' combo whose
// drink option goes to Barra. Selling stays one line at one price; Enviar sends the dish part to
// Cocina and the drink part to Barra, each ticket with the combo's name and only its part; Listo,
// Rehacer and the void ticket work per part; the table's tile counts the kitchen's part.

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

const group = (n: number, name: string, options: [number, string, string | null][]) =>
  ({
    id: id(n),
    name,
    min_select: 1,
    max_select: 1,
    is_active: true,
    version: 1,
    options: options.map(([o, option, at], i) => ({
      id: id(o),
      name: option,
      price_delta: centavos(0),
      sort_order: i,
      is_active: true,
      ingredient_effects: [],
      station_id: at,
    })),
  }) as ModifierGroup;
const PLATILLO = group(720, 'Platillo', [[721, 'Mini quesadilla', null]]);
const BEBIDA = group(730, 'Bebida', [
  [731, 'Agua de jamaica', BARRA.id],
  [732, 'Leche', null],
]);
const POSTRE = group(740, 'Postre', [[741, 'Helado de vainilla', null]]);
const INFANTIL = item(750, 'Menú infantil', 11900, {
  kind: 'combo',
  short_name: 'INFANTIL',
  station_id: COCINA.id,
  modifier_group_ids: [PLATILLO.id, BEBIDA.id, POSTRE.id],
});
const NO_STATION = item(751, 'Menú sin estación', 11900, {
  kind: 'combo',
  modifier_group_ids: [PLATILLO.id, BEBIDA.id],
});
// Skeptic review round 1: every option marked, the dish's own at Cocina, on a dish with no station.
const PLATILLO_COCINA = group(760, 'Platillo', [[761, 'Molletes', COCINA.id]]);
const ALL_MARKED = item(752, 'Menú todo marcado', 11900, {
  kind: 'combo',
  modifier_group_ids: [PLATILLO_COCINA.id, BEBIDA.id, POSTRE.id],
});
const TACO = { ...PASTOR, station_id: COCINA.id };
const NOBODY = new Map<string, boolean>();

async function tablet(failAt: string | null = null) {
  const jobs: PrintJob[] = [];
  const driver: PrintDriver = {
    print: (job) => {
      jobs.push(job);
      return Promise.resolve(
        // `timeout`: the ticket may have come out, so the send marks nothing at that station.
        job.stationName === failAt ? { ok: false, reason: 'timeout' } : { ok: true },
      );
    },
  };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: STATIONS,
      menu_items: [INFANTIL, NO_STATION, ALL_MARKED, TACO],
      modifier_groups: [PLATILLO, BEBIDA, POSTRE, PLATILLO_COCINA],
      staff: [{ ...ANA, permissions: ['pos.sell', 'pos.void', 'pos.kitchen'] }],
    }),
  );
  let clock = Date.parse('2026-12-27T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    {
      staffId: ANA.id,
      deviceId: id(900),
      folioPrefix: 'A',
      permissions: ['pos.sell', 'pos.void', 'pos.kitchen'],
    },
    () => (clock += 1000),
    () => driver,
  );
  return { db, commands, jobs, now: () => clock };
}

const COMBO = [{ optionId: id(721) }, { optionId: id(731) }, { optionId: id(741) }];

async function saved(db: Awaited<ReturnType<typeof tablet>>['db'], orderId: string) {
  const order = await readOrder(db, orderId);
  if (order === null) throw new Error('the order was not saved');
  return order;
}
const text = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []);

async function soldAndSent(t: Awaited<ReturnType<typeof tablet>>, menuItemId = INFANTIL.id) {
  let order = await t.commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId, options: COMBO.slice(0, menuItemId === INFANTIL.id ? 3 : 2) },
  );
  order = await t.commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: TACO.id });
  const before = order;
  await t.commands.sendOrder(order.id);
  const sent = await saved(t.db, order.id);
  return { before, sent, combo: sent.lines?.find((l) => l.menu_item_id === menuItemId) };
}

describe('a combo’s parts go to their own stations (#1725)', () => {
  it('sells as one line at one price, the drink carrying Barra', async () => {
    const t = await tablet();
    const { before, sent, combo } = await soldAndSent(t);
    expect(sent.lines?.filter((l) => l.menu_item_id === INFANTIL.id)).toHaveLength(1);
    expect(combo?.price).toBe(11900);
    expect(combo?.modifiers?.map((m) => m.station_id ?? null)).toEqual([null, BARRA.id, null]);
    expect(sent.totals).toEqual(before.totals);
    expect(sendTargets(before.lines ?? [], STATIONS, () => true).names).toEqual([
      'Cocina',
      'Barra',
    ]);
  });

  it('Enviar prints the dish at Cocina and only the drink at Barra, each with the combo and table', async () => {
    const t = await tablet();
    const { sent, combo } = await soldAndSent(t);
    const byStation = Object.fromEntries(t.jobs.map((job) => [job.stationName, text(job)]));
    expect(Object.keys(byStation).sort()).toEqual(['Barra', 'Cocina']);
    expect(byStation.Cocina).toContain('INFANTIL');
    expect(byStation.Cocina?.toLowerCase()).toContain('mini quesadilla');
    expect(byStation.Cocina?.toLowerCase()).toContain('helado de vainilla');
    expect(byStation.Cocina?.toLowerCase()).not.toContain('jamaica');
    expect(byStation.Barra).toContain('INFANTIL');
    expect(byStation.Barra?.toLowerCase()).toContain('agua de jamaica');
    expect(byStation.Barra?.toLowerCase()).not.toContain('quesadilla');
    expect(byStation.Barra?.toLowerCase()).not.toContain('pastor');
    const sents = (sent.events ?? []).filter((e) => e.kind === 'sent');
    const named = (s: Station) =>
      sents.filter((e) => e.data?.station_id === s.id).flatMap((e) => e.data?.line_ids);
    expect(named(BARRA)).toEqual([combo?.id]);
    expect(named(COCINA)).toContain(combo?.id);
    // One round, one `sent_at`: the line is sent once, its parts each have their ticket.
    expect(combo?.sent_at).not.toBeNull();
    await t.commands.sendOrder(sent.id);
    expect(t.jobs).toHaveLength(2);
  });

  it('each screen shows its part, and Listo at one station leaves the other part waiting', async () => {
    const t = await tablet();
    const { sent, combo } = await soldAndSent(t);
    const at = (s: Station, order: Order) =>
      kitchenTickets([order], STATIONS, s.id, t.now(), NOBODY);
    const [barra] = at(BARRA, sent);
    expect(barra?.lines.map((l) => [l.name, l.modifiers])).toEqual([
      ['INFANTIL', ['Agua de jamaica']],
    ]);
    const [cocina] = at(COCINA, sent);
    expect(cocina?.lines.find((l) => l.id === combo?.id)?.modifiers).toEqual([
      'Mini quesadilla',
      'Helado de vainilla',
    ]);
    // Cocina marks its dishes: Barra's drink is still waiting, the tile reads the kitchen ready.
    await t.commands.markKitchenReady(sent.id, COCINA.id, cocina?.lineIds ?? []);
    let after = await saved(t.db, sent.id);
    expect(at(COCINA, after)).toEqual([]);
    expect(at(BARRA, after).map((x) => x.lineIds)).toEqual([[combo?.id]]);
    const wait = (order: Order) =>
      kitchenWaitOf([order], t.now(), { stations: STATIONS, kitchen: NOBODY });
    expect(wait(after)).toEqual({ state: 'ready' });
    // Barra marks the drink: gone from Barra, on its Listas with only the drink.
    await t.commands.markKitchenReady(sent.id, BARRA.id, [combo?.id ?? '']);
    after = await saved(t.db, sent.id);
    expect(at(BARRA, after)).toEqual([]);
    const listas = readyTickets([after], STATIONS, BARRA.id, t.now(), NOBODY);
    expect(listas.map((row) => row.lines.map((l) => l.modifiers))).toEqual([[['Agua de jamaica']]]);
  });

  it('a tile counts the kitchen’s part of a combo as one plate (“1 de 2 listos”)', async () => {
    const t = await tablet();
    const { sent, combo } = await soldAndSent(t);
    await t.commands.markKitchenReady(sent.id, COCINA.id, [combo?.id ?? '']);
    const after = await saved(t.db, sent.id);
    const wait = kitchenWaitOf([after], t.now(), { stations: STATIONS, kitchen: NOBODY });
    expect(wait).toMatchObject({ state: 'waiting', done: { ready: 1, total: 2 } });
    // Barra's Listo of the drink alone readies nothing on Cocina's tile.
    const t2 = await tablet();
    const other = await soldAndSent(t2);
    await t2.commands.markKitchenReady(other.sent.id, BARRA.id, [other.combo?.id ?? '']);
    const barOnly = await saved(t2.db, other.sent.id);
    expect(
      kitchenWaitOf([barOnly], t2.now(), { stations: STATIONS, kitchen: NOBODY }),
    ).toMatchObject({ state: 'waiting' });
    expect(
      kitchenWaitOf([barOnly], t2.now(), { stations: STATIONS, kitchen: NOBODY }),
    ).not.toHaveProperty('done');
  });

  it('Rehacer of only the drink goes to Barra with only the drink; the dish’s own part is the default', async () => {
    const t = await tablet();
    const { sent, combo } = await soldAndSent(t);
    if (combo === undefined) throw new Error('no combo');
    expect(remakeSheet.remakeParts(combo, STATIONS).map((p) => p.label)).toEqual([
      'Mini quesadilla, Helado de vainilla · Cocina',
      'Agua de jamaica · Barra',
    ]);
    t.jobs.length = 0;
    await t.commands.remakeDish(sent.id, combo.id, {
      note: 'Sin hielo',
      reasonCode: null,
      stationId: BARRA.id,
    });
    expect(t.jobs.map((job) => job.stationName)).toEqual(['Barra']);
    expect(text(t.jobs[0]).toLowerCase()).toContain('agua de jamaica');
    expect(text(t.jobs[0]).toLowerCase()).not.toContain('quesadilla');
    let after = await saved(t.db, sent.id);
    const rehacer = kitchenTickets([after], STATIONS, BARRA.id, t.now(), NOBODY).filter(
      (x) => x.remake !== null,
    );
    expect(rehacer.map((x) => x.lines.map((l) => l.modifiers))).toEqual([[['Agua de jamaica']]]);
    expect(
      kitchenTickets([after], STATIONS, COCINA.id, t.now(), NOBODY).some((x) => x.remake !== null),
    ).toBe(false);
    // Without a part: the dish's own, at Cocina, as before.
    t.jobs.length = 0;
    await t.commands.remakeDish(sent.id, combo.id, { note: null, reasonCode: null });
    after = await saved(t.db, sent.id);
    expect(t.jobs.map((job) => job.stationName)).toEqual(['Cocina']);
    const remakes = (after.events ?? []).filter((e) => e.kind === 'line_remade');
    expect(remakes.map((e) => e.data?.station_id)).toEqual([BARRA.id, COCINA.id]);
    expect(after.totals).toEqual(sent.totals);
  });

  it('a voided combo prints its cancellation at both stations, each with its part', async () => {
    const t = await tablet();
    const { sent, combo } = await soldAndSent(t);
    t.jobs.length = 0;
    await t.commands.voidDish(sent.id, combo?.id ?? '', {
      reasonCode: 'error',
      note: null,
      wasPrepared: false,
      authorizer: null,
    });
    const byStation = Object.fromEntries(t.jobs.map((job) => [job.stationName, text(job)]));
    expect(Object.keys(byStation).sort()).toEqual(['Barra', 'Cocina']);
    expect(byStation.Barra?.toLowerCase()).toContain('agua de jamaica');
    expect(byStation.Barra?.toLowerCase()).not.toContain('quesadilla');
  });

  it('an option with no station of its own goes with the dish; a dish with no station, to Cocina', async () => {
    const t = await tablet();
    const { sent, combo } = await soldAndSent(t, NO_STATION.id);
    expect(combo?.modifiers?.map((m) => m.station_id ?? null)).toEqual([null, BARRA.id]);
    const byStation = Object.fromEntries(t.jobs.map((job) => [job.stationName, text(job)]));
    expect(byStation.Cocina?.toLowerCase()).toContain('mini quesadilla');
    expect(byStation.Barra?.toLowerCase()).toContain('agua de jamaica');
    // Leche has no station: the whole combo stays at Cocina, as before.
    const milk = await t.commands.addDish(
      { orderId: sent.id, tableId: null },
      {
        menuItemId: INFANTIL.id,
        options: [{ optionId: id(721) }, { optionId: id(732) }, { optionId: id(741) }],
      },
    );
    t.jobs.length = 0;
    await t.commands.sendOrder(milk.id);
    expect(t.jobs.map((job) => job.stationName)).toEqual(['Cocina']);
    expect(text(t.jobs[0]).toLowerCase()).toContain('leche');
  });

  it('Barra’s ticket timed out: sent another way, the drink is in the reroute record', async () => {
    const t = await tablet('Barra');
    const { sent, combo } = await soldAndSent(t);
    expect(
      (sent.events ?? []).some((e) => e.kind === 'sent' && e.data?.station_id === BARRA.id),
    ).toBe(false);
    await t.commands.confirmSent(sent.id, BARRA.id, [combo?.id ?? ''], {
      printerId: 'p2',
      name: 'Impresora de caja',
      fromName: 'Barra',
    });
    const after = await saved(t.db, sent.id);
    const moved = (after.events ?? []).filter((e) => e.kind === 'print_rerouted');
    expect(moved.map((e) => e.data?.line_ids)).toEqual([[combo?.id]]);
    expect(
      (after.events ?? []).filter((e) => e.kind === 'sent' && e.data?.station_id === BARRA.id),
    ).toHaveLength(1);
  });

  it('a sent combo that took a new id (a part void, a join) is never sent again, and its void reaches both stations', async () => {
    // Review round 3: no `sent` event names the new line, so every part read as unsent.
    const t = await tablet();
    let order = await t.commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: INFANTIL.id, qty: 2, options: COMBO },
    );
    await t.commands.sendOrder(order.id);
    order = await saved(t.db, order.id);
    const two = order.lines?.[0];
    await t.commands.voidDish(order.id, two?.id ?? '', {
      reasonCode: 'error',
      note: null,
      wasPrepared: false,
      qty: 1,
      authorizer: null,
    });
    order = await saved(t.db, order.id);
    const rest = order.lines?.find((l) => l.void == null && l.superseded_by == null);
    expect(rest?.id).not.toBe(two?.id);
    expect(owedPartsOf(order, STATIONS)).toEqual([]);
    t.jobs.length = 0;
    await expect(t.commands.sendOrder(order.id)).resolves.toMatchObject({ sent: [] });
    expect(t.jobs).toEqual([]);
    await t.commands.voidDish(order.id, rest?.id ?? '', {
      reasonCode: 'error',
      note: null,
      wasPrepared: false,
      authorizer: null,
    });
    expect(t.jobs.map((job) => job.stationName).sort()).toEqual(['Barra', 'Cocina']);
  });

  it('a copy of Barra’s second drink ticket says it is an addition', async () => {
    const t = await tablet();
    const { sent } = await soldAndSent(t);
    await t.commands.addDish(
      { orderId: sent.id, tableId: null },
      {
        menuItemId: INFANTIL.id,
        options: COMBO,
      },
    );
    await t.commands.sendOrder(sent.id);
    t.jobs.length = 0;
    await t.commands.reprintKitchen(sent.id, BARRA.id);
    expect(t.jobs.map((job) => job.stationName)).toEqual(['Barra']);
    expect(text(t.jobs[0])).toContain(paper.kitchen.addition);
  });

  it('Cocina’s ticket timed out, Barra’s printed: the combo still owes Cocina, and Enviar sends it', async () => {
    // Skeptic review round 2: the screen read the combo as sent and hid Enviar.
    const t = await tablet('Cocina');
    const { sent, combo } = await soldAndSent(t);
    expect(combo?.sent_at).not.toBeNull();
    expect(owedPartsOf(sent, STATIONS)).toEqual([{ line: combo, stations: [COCINA.id] }]);
    const t2Jobs = t.jobs.length;
    await t.commands.sendOrder(sent.id);
    const again = t.jobs.slice(t2Jobs);
    expect(again.map((job) => job.stationName)).toEqual(['Cocina']);
    expect(text(again[0]).toLowerCase()).toContain('mini quesadilla');
    expect(text(again[0]).toLowerCase()).not.toContain('jamaica');
  });

  it('a combo held “En espera”, sent, whose Barra ticket timed out: a plain Enviar sends the drink', async () => {
    // With #1714: the line keeps `held` once sent, so a plain Enviar must not skip its owed part.
    const t = await tablet('Barra');
    let order = await t.commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: INFANTIL.id, options: COMBO },
    );
    await t.commands.holdDishes(order.id, [order.lines?.[0]?.id ?? ''], true);
    await t.commands.sendOrder(order.id, undefined, undefined, 'waiting');
    order = await saved(t.db, order.id);
    expect(order.lines?.[0]?.held).toBe(true);
    expect(owedPartsOf(order, STATIONS).map((owed) => owed.stations)).toEqual([[BARRA.id]]);
    const before = t.jobs.length;
    await t.commands.sendOrder(order.id);
    expect(t.jobs.slice(before).map((job) => job.stationName)).toEqual(['Barra']);
  });

  it('on a tablet that does not know the dish’s station, its fallback ticket keeps the dish’s options', () => {
    // Security review round 2: sold where the dish's station existed, read where it does not.
    const line = {
      id: id(990),
      name: 'Menú infantil',
      station_id: id(799),
      modifiers: [
        { name: 'Mini quesadilla', station_id: null },
        { name: 'Helado', station_id: COCINA.id },
        { name: 'Agua de jamaica', station_id: BARRA.id },
      ],
    } as unknown as OrderLine;
    const names = (at: Station) =>
      (partLine(line, at.id, STATIONS).modifiers ?? []).map((m) => m.name);
    expect(names(COCINA)).toEqual(['Mini quesadilla', 'Helado']);
    expect(names(BARRA)).toEqual(['Agua de jamaica']);
  });

  it('an option marked for the station a dish with no station goes to is the dish’s own part', async () => {
    const t = await tablet();
    const order = await t.commands.addDish(
      { orderId: null, tableId: id(401) },
      {
        menuItemId: ALL_MARKED.id,
        options: [{ optionId: id(761) }, { optionId: id(731) }, { optionId: id(741) }],
      },
    );
    await t.commands.sendOrder(order.id);
    const sent = await saved(t.db, order.id);
    const combo = sent.lines?.[0];
    expect(combo?.modifiers?.map((m) => m.station_id ?? null)).toEqual([null, BARRA.id, null]);
    const byStation = Object.fromEntries(t.jobs.map((job) => [job.stationName, text(job)]));
    expect(byStation.Cocina?.toLowerCase()).toContain('molletes');
    expect(byStation.Cocina?.toLowerCase()).toContain('helado de vainilla');
    expect(byStation.Barra?.toLowerCase()).not.toContain('helado');
    await t.commands.markKitchenReady(sent.id, COCINA.id, [combo?.id ?? '']);
    await t.commands.markKitchenReady(sent.id, BARRA.id, [combo?.id ?? '']);
    const after = await saved(t.db, sent.id);
    expect(kitchenTickets([after], STATIONS, COCINA.id, t.now(), NOBODY)).toEqual([]);
    expect(kitchenTickets([after], STATIONS, BARRA.id, t.now(), NOBODY)).toEqual([]);
    expect(readyLineIds(after, NOBODY).has(combo?.id ?? '')).toBe(true);
  });
});
