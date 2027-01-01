import type { Station } from '@tamal/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintJob } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, item, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// TM-2126 (waiter loop r122): another tablet sent the same dish within seconds. What this
// tablet prints from a `sent` event (a held ticket at its time, "Reimprimir comanda") is what
// the event draws: its station's earliest send of each dish, so no second slip of one dish.

const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const ELOTE = { ...item(203, 'Elote', 2000), station_id: COCINA.id };
const START = Date.parse('2026-12-16T18:00:00Z');
const PICKUP = '2026-12-16T19:40:00.000Z';
const OTHER_TABLET = id(901);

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
    snapshotOf({ stations: [COCINA], menu_items: [TACO, ELOTE], staff: [ANA] }),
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
  /** What a pull of the other tablet's "Enviar" brings: its `sent` event, at `atMs`. */
  const otherSent = async (orderId: string, n: number, atMs: number, lineIds: string[]) => {
    const event = {
      id: id(8800 + n),
      kind: 'sent',
      at: new Date(atMs).toISOString(),
      by: ANA.id,
      authorized_by: null,
      device_id: OTHER_TABLET,
      reason_code: null,
      note: null,
      data: { station_id: COCINA.id, line_ids: lineIds },
    };
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = json_insert(doc, '$.events[#]', json(?)) WHERE id = ?`,
        params: [JSON.stringify(event), orderId],
      },
    ]);
  };
  return { db, commands, jobs, otherSent };
}

const names = (job: PrintJob | undefined) => JSON.stringify(job?.ticket.blocks ?? []).toLowerCase();

describe('a held ticket printed at its time (TM-2126)', () => {
  it('prints nothing when another tablet sent the same dish earlier', async () => {
    const { db, commands, jobs, otherSent } = await tablet();
    const open = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: TACO.id },
    );
    await commands.setPickup(open.id, PICKUP);
    await commands.sendOrder(open.id);
    const order = await readOrder(db, open.id);
    const eventId = order?.events?.find((e) => e.kind === 'sent')?.id ?? '';
    await otherSent(open.id, 1, START - 60_000, [order?.lines?.[0]?.id ?? '']);
    await commands.fireKitchen(open.id);
    jobs.length = 0;

    expect(await commands.printHeldKitchenForDevice(open.id, eventId)).toBeNull();
    expect(jobs).toHaveLength(0);
  });
});

describe('"Reimprimir comanda" after another tablet sent too (TM-2126)', () => {
  it("copies Cocina's last ticket: only the dish the other send added", async () => {
    const { db, commands, jobs, otherSent } = await tablet();
    let order = await commands.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: TACO.id },
    );
    await commands.sendOrder(order.id);
    order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: ELOTE.id });
    const [taco, elote] = (await readOrder(db, order.id))?.lines ?? [];
    // The other tablet had the taco unsent still and sent it with the elote.
    const later = START + 60_000;
    await db.batch([
      {
        sql: `UPDATE pos_order SET doc = json_set(doc, '$.lines[1].sent_at', ?) WHERE id = ?`,
        params: [new Date(later).toISOString(), order.id],
      },
    ]);
    await otherSent(order.id, 2, later, [taco?.id ?? '', elote?.id ?? '']);
    jobs.length = 0;

    expect(await commands.reprintKitchen(order.id, COCINA.id)).toEqual({ ok: true });
    expect(jobs).toHaveLength(1);
    expect(names(jobs[0])).toContain('elote');
    expect(names(jobs[0])).not.toContain('pastor');
  });
});
