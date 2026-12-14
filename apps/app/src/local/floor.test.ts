import type { Area, Order, Table } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, order, pullOf, snapshotOf } from './fixtures.testing';
import { readFloor } from './queries';

async function fresh() {
  const db = openTestDb();
  await migrate(db);
  return db;
}

const area = (n: number, name: string, extra: Partial<Area> = {}): Area => ({
  id: id(n),
  location_id: LOCATION_ID,
  name,
  version: 1,
  ...extra,
});
const table = (n: number, areaId: string, label: string, extra: Partial<Table> = {}): Table => ({
  id: id(n),
  area_id: areaId,
  label,
  version: 1,
  ...extra,
});
const seated = (n: number, tableId: string | null, status: Order['status'] = 'open') =>
  ({ ...order(n, status), table_id: tableId }) as Order;

describe('the floor as the local database holds it', () => {
  it('groups tables by area in their order, with each table its open orders', async () => {
    const db = await fresh();
    await applySnapshot(
      db,
      snapshotOf({
        areas: [area(400, 'Salón', { sort_order: 2 }), area(401, 'Terraza', { sort_order: 1 })],
        tables: [
          table(410, id(400), '2', { sort_order: 2 }),
          table(411, id(400), '1', { sort_order: 1 }),
          table(412, id(401), 'T1'),
        ],
        open_orders: [seated(500, id(411)), seated(501, id(411)), seated(502, null)],
        shift_orders: [seated(503, id(410), 'closed')],
        staff: [ANA],
      }),
    );
    const floor = await readFloor(db);
    expect(floor.areas.map((a) => a.area.name)).toEqual(['Terraza', 'Salón']);
    expect(floor.areas[1]?.tables.map((t) => t.table.label)).toEqual(['1', '2']);
    expect(floor.areas[1]?.tables[0]?.orders.map((o) => o.id)).toEqual([id(500), id(501)]);
    // A closed order that is only kept for the shift's cash is not on the floor.
    expect(floor.areas[1]?.tables[1]?.orders).toEqual([]);
    expect(floor.elsewhere.map((o) => o.id)).toEqual([id(502)]);
    expect(floor.names[ANA.id]).toBe('Ana');
  });

  it('leaves out archived areas and tables, and keeps their orders in sight', async () => {
    const db = await fresh();
    await applySnapshot(
      db,
      snapshotOf({
        areas: [area(400, 'Salón'), area(401, 'Patio viejo', { is_active: false })],
        tables: [
          table(410, id(400), '1'),
          table(411, id(400), '2', { is_active: false }),
          table(412, id(401), 'P1'),
        ],
        open_orders: [seated(500, id(411))],
      }),
    );
    const floor = await readFloor(db);
    expect(floor.areas.map((a) => a.area.name)).toEqual(['Salón']);
    expect(floor.areas[0]?.tables.map((t) => t.table.label)).toEqual(['1']);
    // The guests of an archived table are still being served: the order stays visible.
    expect(floor.elsewhere.map((o) => o.id)).toEqual([id(500)]);
  });

  it('follows a pull: an order another device opened, and one that closed', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf({ open_orders: [] }));
    expect((await readFloor(db)).areas[0]?.tables[0]?.orders).toEqual([]);
    await applyPull(db, pullOf('11', { orders: [seated(600, id(401))] }));
    expect((await readFloor(db)).areas[0]?.tables[0]?.orders.map((o) => o.id)).toEqual([id(600)]);
    await applyPull(db, pullOf('12', { orders: [seated(600, id(401), 'closed')] }));
    expect((await readFloor(db)).areas[0]?.tables[0]?.orders).toEqual([]);
  });
});
