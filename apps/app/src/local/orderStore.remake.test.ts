import type { Order, Permission, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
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
  LOCATION_ID,
  PASTOR,
  snapshotOf,
  T0,
  VOID_MANAGER,
} from './fixtures.testing';
import { kitchenTickets } from './kitchenDocs';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1597 (proposed, recommended default "rehacer-libre"): "Rehacer" on a sent dish. The kitchen
// gets a REHACER ticket for that dish with what changes (by the normal print path, so its allergy
// still prints), the bill does not change, no manager's PIN is asked, and the remake is a fact
// added by id: who, when, what changes and an optional reason. It works on a paid check without
// undoing the payment.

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
const SHIFT: Shift = {
  id: id(710),
  location_id: LOCATION_ID,
  device_id: id(901),
  business_date: '2026-12-16',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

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

async function tablet(driver: PrintDriver, permissions: Permission[] = ['pos.sell', 'pos.pay']) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA, BARRA],
      menu_items: [TACO, BEBIDA],
      staff: [ANA, VOID_MANAGER],
      open_shifts: [SHIFT],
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

const text = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []);

describe('Rehacer on a sent dish (#1597)', () => {
  it('prints REHACER at the dish’s station with the change, its allergy, and leaves the bill', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const sent = await sentTableOf(db, commands);
    const taco = sent.lines?.find((l) => l.station_id === COCINA.id);
    jobs.length = 0;

    const result = await commands.remakeDish(sent.id, taco?.id ?? '', {
      note: 'Sin cebolla',
      reasonCode: 'cliente',
    });

    expect(result.outcome).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.stationName).toBe('Cocina');
    expect(jobs[0]?.ticket.kind).toBe('kitchen');
    const out = text(jobs[0]);
    expect(out).toContain(paper.kitchen.remake);
    expect(out).toContain('CAMBIO: SIN CEBOLLA');
    expect(out).toContain('ALERGIA: CACAHUATE');
    expect(out).not.toContain(paper.kitchen.addition);
    expect(out.toLowerCase()).not.toContain('agua');

    const after = await readOrder(db, sent.id);
    expect(after?.totals).toEqual(sent.totals);
    expect(after?.lines?.map((l) => [l.id, l.amounts])).toEqual(
      sent.lines?.map((l) => [l.id, l.amounts]),
    );
    const remakes = (after?.events ?? []).filter((e) => e.kind === 'line_remade');
    expect(remakes).toHaveLength(1);
    expect(remakes[0]).toMatchObject({
      by: ANA.id,
      device_id: id(900),
      authorized_by: null,
      note: 'Sin cebolla',
      reason_code: 'cliente',
      data: { line_id: taco?.id, station_id: COCINA.id },
    });
    expect(remakes[0]?.waste_cost ?? null).toBeNull();
    expect((after?.events ?? []).some((e) => e.kind === 'print_failed')).toBe(false);
  });

  it('a second remake of the same dish is another fact, with its own id', async () => {
    const { driver } = printer();
    const { db, commands } = await tablet(driver);
    const sent = await sentTableOf(db, commands);
    const taco = sent.lines?.find((l) => l.station_id === COCINA.id);
    await commands.remakeDish(sent.id, taco?.id ?? '', { note: 'Sin cebolla', reasonCode: null });
    await commands.remakeDish(sent.id, taco?.id ?? '', { note: null, reasonCode: 'accidente' });
    const after = await readOrder(db, sent.id);
    const remakes = (after?.events ?? []).filter((e) => e.kind === 'line_remade');
    expect(new Set(remakes.map((e) => e.id)).size).toBe(2);
    expect(remakes.map((e) => [e.note, e.reason_code])).toEqual([
      ['Sin cebolla', null],
      [null, 'accidente'],
    ]);
  });

  it('works on a paid check without undoing the payment', async () => {
    const { jobs, driver } = printer();
    const { db, commands } = await tablet(driver);
    const sent = await sentTableOf(db, commands);
    const paid = await commands.pay(sent.id, {
      checkId: sent.checks[0]?.id ?? '',
      method: 'cash',
      amount: sent.totals.total,
      tip: 0,
      tendered: sent.totals.total,
    });
    expect(paid.status).toBe('closed');
    const taco = paid.lines?.find((l) => l.station_id === COCINA.id);
    jobs.length = 0;

    await commands.remakeDish(paid.id, taco?.id ?? '', { note: 'Sin cebolla', reasonCode: null });

    const after = await readOrder(db, paid.id);
    expect(after?.status).toBe('closed');
    expect(after?.payments).toEqual(paid.payments);
    expect(after?.totals).toEqual(paid.totals);
    expect(jobs.map((j) => j.stationName)).toEqual(['Cocina']);
  });

  it('a printer that fails keeps the remake and records `print_failed`', async () => {
    const { driver, state } = printer();
    const { db, commands } = await tablet(driver);
    const sent = await sentTableOf(db, commands);
    const taco = sent.lines?.find((l) => l.station_id === COCINA.id);
    state.answer = { ok: false, reason: 'paper_out' };

    const result = await commands.remakeDish(sent.id, taco?.id ?? '', {
      note: 'Sin cebolla',
      reasonCode: null,
    });

    expect(result.outcome).toEqual({ ok: false, reason: 'paper_out' });
    const after = await readOrder(db, sent.id);
    expect((after?.events ?? []).filter((e) => e.kind === 'line_remade')).toHaveLength(1);
    const failed = (after?.events ?? []).filter((e) => e.kind === 'print_failed');
    expect(failed[0]?.data).toMatchObject({ ticket: 'kitchen', station_id: COCINA.id });
  });

  it('refuses a dish not sent, or voided, and a person who may not sell', async () => {
    const { driver } = printer();
    const { db, commands } = await tablet(driver);
    const sent = await sentTableOf(db, commands);
    const fresh = await commands.addDish(
      { orderId: sent.id, tableId: null },
      { menuItemId: TACO.id },
    );
    const unsent = fresh.lines?.find((l) => l.sent_at == null);
    await expect(
      commands.remakeDish(sent.id, unsent?.id ?? '', { note: null, reasonCode: null }),
    ).rejects.toMatchObject({ code: 'line_not_sent' });

    const voided = sent.lines?.find((l) => l.station_id === BARRA.id);
    await commands.voidDish(sent.id, voided?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      authorizer: {
        staffId: VOID_MANAGER.id,
        keys: { proofKey: crypto.getRandomValues(new Uint8Array(32)) },
      },
    });
    await expect(
      commands.remakeDish(sent.id, voided?.id ?? '', { note: null, reasonCode: null }),
    ).rejects.toMatchObject({ code: 'line_voided' });

    const kitchenOnly = await tablet(driver, ['pos.kitchen']);
    await expect(
      kitchenOnly.commands.remakeDish(sent.id, sent.lines?.[0]?.id ?? '', {
        note: null,
        reasonCode: null,
      }),
    ).rejects.toMatchObject({ code: 'sell_permission_missing' });
  });
});

describe('the REHACER ticket on Cocina (#1597)', () => {
  const NOW = Date.parse('2026-12-16T18:30:00Z');
  const wall = async (
    db: Awaited<ReturnType<typeof tablet>>['db'],
    orderId: string,
    at = COCINA,
  ) => {
    const order = await readOrder(db, orderId);
    return kitchenTickets(order === null ? [] : [order], [COCINA, BARRA], at.id, NOW, new Map());
  };

  it('a remade dish is its own ticket, marked, after the first one got its Listo', async () => {
    const { driver } = printer();
    const { db, commands } = await tablet(driver, ['pos.sell', 'pos.pay', 'pos.kitchen']);
    const sent = await sentTableOf(db, commands);
    const taco = sent.lines?.find((l) => l.station_id === COCINA.id);
    const [first] = await wall(db, sent.id);
    await commands.markKitchenReady(sent.id, COCINA.id, first?.lineIds ?? []);
    expect(await wall(db, sent.id)).toEqual([]);

    const { order } = await commands.remakeDish(sent.id, taco?.id ?? '', {
      note: 'Sin cebolla',
      reasonCode: 'cliente',
    });
    const remake = order.events?.find((e) => e.kind === 'line_remade');
    const tickets = await wall(db, sent.id);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      key: `${sent.id}:${remake?.id}`,
      lineIds: [],
      remakeIds: [remake?.id],
      remake: { change: 'Sin cebolla', reason: 'Lo pidió el cliente' },
      addition: false,
    });
    expect(tickets[0]?.lines.map((l) => [l.id, l.allergy])).toEqual([[taco?.id, 'Cacahuate']]);
    // Barra keeps only its own sent ticket (the water): the remake is Cocina's.
    expect((await wall(db, sent.id, BARRA)).map((t) => t.remake)).toEqual([null]);

    // "Listo" on it names the remake: the first ticket stays done, and the wall is clear.
    await commands.markKitchenReady(sent.id, COCINA.id, [], tickets[0]?.remakeIds ?? []);
    expect(await wall(db, sent.id)).toEqual([]);
    const after = await readOrder(db, sent.id);
    const listo = (after?.events ?? []).filter((e) => e.kind === 'kitchen_ready').at(-1);
    expect(listo?.data).toEqual({ station_id: COCINA.id, line_ids: [], remake_ids: [remake?.id] });
  });

  it('shows no REHACER ticket for a dish nobody sent (security review round 2)', async () => {
    const { driver } = printer();
    const { db, commands } = await tablet(driver, ['pos.sell', 'pos.pay', 'pos.kitchen']);
    const sent = await sentTableOf(db, commands);
    const taco = sent.lines?.find((l) => l.station_id === COCINA.id);
    const { order } = await commands.remakeDish(sent.id, taco?.id ?? '', {
      note: 'Sin cebolla',
      reasonCode: null,
    });
    // What a modified tablet could push: the same remake on the dish as if never sent.
    const unsent: Order = {
      ...order,
      lines: (order.lines ?? []).map((l) => (l.id === taco?.id ? { ...l, sent_at: null } : l)),
    };
    const tickets = kitchenTickets([unsent], [COCINA, BARRA], COCINA.id, NOW, new Map());
    expect(tickets.filter((t) => t.remake !== null)).toEqual([]);
  });
});

async function sentTableOf(
  db: Awaited<ReturnType<typeof tablet>>['db'],
  commands: Awaited<ReturnType<typeof tablet>>['commands'],
) {
  let order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id, qty: 2, allergy: { allergens: ['peanut'], other: false } },
  );
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  await commands.sendOrder(order.id);
  const saved = await readOrder(db, order.id);
  if (saved === null) throw new Error('the order was not saved');
  return saved;
}
