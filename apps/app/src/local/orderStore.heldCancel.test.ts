import { centavos, type Shift, type Station } from '@tamal/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

// TM-2138 (proposed, recommended default): a take-out still held from the kitchen ("Programado")
// is cancelled, or a dish of it taken off, by a waiter with no manager's PIN and no "¿Ya se
// preparó?"; nothing prints at the station (it never had the dish). Once the hold ends, the
// tablet refuses the no-PIN path ("kitchen_released") and the sheet asks for the PIN.

const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const DEVICE = id(900);
const SHIFT: Shift = {
  id: id(702),
  location_id: LOCATION_ID,
  device_id: DEVICE,
  business_date: '2026-12-16',
  opened_at: '2026-12-16T17:00:00Z',
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: '2026-12-16T17:00:00Z',
  flags: [],
};
const START = Date.parse('2026-12-16T18:00:00Z');
const PICKUP = '2026-12-16T19:40:00.000Z';
const FIRED = Date.parse('2026-12-16T19:25:00Z');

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

/** A waiter with `pos.sell` and `pos.pay` (no `pos.void`) and a held take-out of two dishes. */
async function heldTakeout() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [TACO, AGUA],
      staff: [ANA],
      open_shifts: [SHIFT],
    }),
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
    { staffId: ANA.id, deviceId: DEVICE, folioPrefix: 'A', permissions: ['pos.sell', 'pos.pay'] },
    () => (clock += 1000),
    () => driver,
  );
  const open = await commands.addDish(
    { orderId: null, tableId: null, channel: 'takeout' },
    { menuItemId: TACO.id },
  );
  await commands.addDish(
    { orderId: open.id, tableId: null, channel: 'takeout' },
    {
      menuItemId: AGUA.id,
    },
  );
  await commands.setPickup(open.id, PICKUP);
  await commands.sendOrder(open.id);
  // The server's answer: the pickup on its own clock (fires 15 minutes before).
  await db.batch([
    {
      sql: `UPDATE pos_order SET doc = json_set(doc, '$.pickup_due_at', ?) WHERE id = ?`,
      params: [PICKUP, open.id],
    },
  ]);
  const order = await readOrder(db, open.id);
  const lineIds = (order?.lines ?? []).map((line) => line.id);
  expect(jobs).toHaveLength(0);
  return {
    db,
    commands,
    jobs,
    orderId: open.id,
    lineIds,
    at: (ms: number) => {
      clock = ms;
    },
  };
}

const refusal = (error: unknown) => (error instanceof PosError ? error.code : String(error));

/** Somebody paid $1.00 of it in cash. */
async function paid({ db, commands, orderId }: Awaited<ReturnType<typeof heldTakeout>>) {
  const order = await readOrder(db, orderId);
  await commands.pay(orderId, {
    checkId: order?.checks[0]?.id ?? '',
    method: 'cash',
    amount: 100,
    tip: 0,
    tendered: 100,
  });
}

describe('a held take-out somebody paid (TM-2138 review round 1)', () => {
  it('its cancel goes back to the PIN: the order stays open', async () => {
    const held = await heldTakeout();
    const { db, commands, orderId } = held;
    await paid(held);
    const error: unknown = await commands
      .cancelOrder(orderId, { reasonCode: 'customer_changed', note: null, held: true })
      .catch((e: unknown) => e);
    expect(refusal(error)).toBe('authorization_needed');
    expect((await readOrder(db, orderId))?.status).toBe('open');
  });

  it('a dish of it is still taken off with no PIN, as the server allows', async () => {
    const held = await heldTakeout();
    const { db, commands, orderId, lineIds } = held;
    await paid(held);
    const [first = ''] = lineIds;
    await commands.voidDish(orderId, first, {
      reasonCode: 'customer_changed',
      note: null,
      wasPrepared: false,
      authorizer: null,
      held: true,
    });
    const line = (await readOrder(db, orderId))?.lines?.find((l) => l.id === first);
    expect(line?.void?.authorized_by ?? null).toBeNull();
  });
});

describe('cancelling a held take-out (TM-2138)', () => {
  it('needs no PIN: every dish is taken off as not made, and nothing prints', async () => {
    const { db, commands, jobs, orderId } = await heldTakeout();
    await commands.cancelOrder(orderId, {
      reasonCode: 'customer_changed',
      note: null,
      held: true,
    });
    const saved = await readOrder(db, orderId);
    expect(saved?.status).toBe('cancelled');
    const lines = saved?.lines ?? [];
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.void?.authorized_by ?? null).toBeNull();
      expect(line.void?.authorization_proof ?? null).toBeNull();
      expect(line.void?.was_prepared).toBe(false);
      expect(line.void?.reason_code).toBe('customer_changed');
    }
    const cancel = (saved?.events ?? []).find((e) => e.kind === 'cancelled');
    expect(cancel?.authorized_by ?? null).toBeNull();
    expect(jobs).toHaveLength(0);
  });

  it('once the order fired, the tablet refuses the no-PIN cancel', async () => {
    const { db, commands, orderId, at } = await heldTakeout();
    at(FIRED);
    const error: unknown = await commands
      .cancelOrder(orderId, { reasonCode: 'customer_changed', note: null, held: true })
      .catch((e: unknown) => e);
    expect(refusal(error)).toBe('kitchen_released');
    expect((await readOrder(db, orderId))?.status).toBe('open');
  });

  it('nor after "Mandar ya"', async () => {
    const { commands, orderId } = await heldTakeout();
    await commands.fireKitchen(orderId);
    const error: unknown = await commands
      .cancelOrder(orderId, { reasonCode: 'customer_changed', note: null, held: true })
      .catch((e: unknown) => e);
    expect(refusal(error)).toBe('kitchen_released');
  });
});

describe('Anular a dish of a held take-out (TM-2138)', () => {
  it('needs no PIN and no pos.void, and prints no cancellation', async () => {
    const { db, commands, jobs, orderId, lineIds } = await heldTakeout();
    const [first = ''] = lineIds;
    await commands.voidDish(orderId, first, {
      reasonCode: 'customer_changed',
      note: null,
      wasPrepared: false,
      authorizer: null,
      held: true,
    });
    const line = (await readOrder(db, orderId))?.lines?.find((l) => l.id === first);
    expect(line?.void?.by).toBe(ANA.id);
    expect(line?.void?.authorized_by ?? null).toBeNull();
    expect(line?.void?.was_prepared).toBe(false);
    expect(jobs).toHaveLength(0);
  });

  it('once the order fired, it is refused and the PIN flow follows', async () => {
    const { db, commands, orderId, lineIds, at } = await heldTakeout();
    const [first = ''] = lineIds;
    at(FIRED);
    const error: unknown = await commands
      .voidDish(orderId, first, {
        reasonCode: 'customer_changed',
        note: null,
        wasPrepared: false,
        authorizer: null,
        held: true,
      })
      .catch((e: unknown) => e);
    expect(refusal(error)).toBe('kitchen_released');
    const line = (await readOrder(db, orderId))?.lines?.find((l) => l.id === first);
    expect(line?.void ?? null).toBeNull();
  });
});
