import { type Permission, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver, PrintOutcome } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, AGUA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// Send edges of #1195 and D11: what the screen is told while and after a send.
const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell'] as Permission[],
};
const TABLE_ID = id(401);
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

async function tablet(
  print: (job: { stationName: string }) => PrintOutcome | Promise<PrintOutcome>,
  hooks: { database?: () => void } = {},
) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA, BARRA], menu_items: [TACO, BEBIDA], staff: [ANA] }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const driver: PrintDriver = { print: (job) => Promise.resolve(print(job)) };
  const commands = createOrderCommands(
    () => {
      hooks.database?.();
      return Promise.resolve(db);
    },
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  let order = await commands.addDish({ orderId: null, tableId: TABLE_ID }, { menuItemId: TACO.id });
  order = await commands.addDish({ orderId: order.id, tableId: null }, { menuItemId: BEBIDA.id });
  return { db, commands, order };
}

describe('the station named while its ticket is at the printer (D11)', () => {
  it('is told in the order the tickets go out, kitchen first', async () => {
    const { commands, order } = await tablet(() => ({ ok: true }));
    const named: string[] = [];
    await commands.sendOrder(order.id, undefined, (name) => named.push(name));
    expect(named).toEqual(['Cocina', 'Barra']);
  });
});

describe('a ticket that timed out and then the order could not be saved (#1195)', () => {
  it('is still asked about, with the error', async () => {
    let broken = false;
    const { commands, order } = await tablet(
      (job) => {
        if (job.stationName === 'Cocina') {
          broken = true;
          return { ok: false, reason: 'timeout' };
        }
        return { ok: true };
      },
      {
        database: () => {
          if (broken) throw new Error('disk full');
        },
      },
    );
    const failure = await commands.sendOrder(order.id).catch((e: unknown) => e);
    expect(failure).toMatchObject({ message: 'disk full' });
    const partial = (failure as { partial: { failed: { stationName: string }[] } }).partial;
    expect(partial.failed.map((f) => f.stationName)).toEqual(['Cocina']);
  });
});

describe('an order that closes between two stations (#1195)', () => {
  it('carries what the earlier station did with the error', async () => {
    let cancel: () => Promise<void> = () => Promise.resolve();
    const { db, commands, order } = await tablet(async (job) => {
      if (job.stationName === 'Cocina') await cancel();
      return { ok: true };
    });
    cancel = async () => {
      const current = await readOrder(db, order.id);
      if (current === null) return;
      const gone = { ...current, status: 'cancelled' as const };
      await db.batch([
        {
          sql: `UPDATE pos_order SET status = ?, doc = ? WHERE id = ?`,
          params: [gone.status, JSON.stringify(gone), order.id],
        },
      ]);
    };
    const failure = await commands.sendOrder(order.id).catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'order_not_open' });
    const partial = (failure as { partial: { sent: { stationName: string }[] } }).partial;
    // The kitchen ticket came out, but its save found the order gone: nothing is marked sent.
    expect(partial.sent).toEqual([]);
  });
});
