import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PinKeys } from '../pin/pinCrypto';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { roundTickets } from '../modules/pos/order/lastTickets';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #1302: voiding one unit of a sent line of two: the other stays, the cancellation ticket says 1.

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const keys = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const text = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []).toLowerCase();

async function sentPair() {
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
    snapshotOf({ stations: [COCINA], menu_items: [TACO], staff: [ANA, VOID_MANAGER] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id, qty: 2 },
  );
  await commands.sendOrder(order.id);
  jobs.length = 0;
  return { db, commands, order: (await readOrder(db, order.id)) ?? order, jobs };
}

describe('voiding one of two (#1302)', () => {
  it('keeps one unit owed in its round, prints "1 x", and leaves the sale right', async () => {
    const { db, commands, order, jobs } = await sentPair();
    const line = order.lines?.[0];
    expect(order.totals.total).toBe(5000);
    const after = await commands.voidDish(order.id, line?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      qty: 1,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    expect(after.totals.total).toBe(2500);
    const live = (after.lines ?? []).filter((l) => l.void == null);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ qty: '1', replaces_line_id: null });
    expect(live[0]?.sent_at).toBe(line?.sent_at);
    expect(live[0]?.round_id).toBe(line?.round_id);
    // The cancellation names the one unit, and nothing else prints for the unit that stays.
    expect(jobs).toHaveLength(1);
    expect(text(jobs[0])).toContain('1 x');
    expect(text(jobs[0])).not.toContain('2 x');
    const stored = await readOrder(db, order.id);
    expect(stored?.totals.total).toBe(2500);
  });

  it('a copy of the kitchen ticket after the void lists the unit that stays', async () => {
    const { commands, order, jobs } = await sentPair();
    const line = order.lines?.[0];
    const after = await commands.voidDish(order.id, line?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      qty: 1,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    jobs.length = 0;
    // Before the fix this said `nothing_sent`: the sent event names only the voided line.
    await commands.reprintKitchen(after.id, COCINA.id);
    expect(jobs).toHaveLength(1);
    expect(text(jobs[0])).toContain('taco');
    expect(text(jobs[0])).toContain('1 x');
  });

  // TM-2272: the ⋯ of the round's header still offers the copy, and it lists the unit that stays.
  it('a round’s copy after the void is offered and lists the unit that stays', async () => {
    const { commands, order, jobs } = await sentPair();
    const line = order.lines?.[0];
    const after = await commands.voidDish(order.id, line?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      qty: 1,
      authorizer: { staffId: MANAGER, keys: keys() },
    });
    const roundLineIds = (after.lines ?? []).filter((l) => l.void == null).map((l) => l.id);
    const [offered] = roundTickets(after, [COCINA], roundLineIds);
    expect(offered?.stationId).toBe(COCINA.id);
    jobs.length = 0;

    await commands.reprintKitchen(after.id, COCINA.id, offered?.sentEventId);

    expect(jobs).toHaveLength(1);
    expect(text(jobs[0])).toContain('1 x');
    expect(text(jobs[0])).not.toContain('2 x');
  });
});
