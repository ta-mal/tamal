import type { Order, OrderEvent } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { id, LOCATION_ID, order, snapshotOf } from './fixtures.testing';
import { absorbedTableIds } from './joinedTables';
import { readFloor } from './queries';

// TM-1830 (waiter loop r52): a table whose bill was joined into another table's stays occupied
// on the floor ("Unida a Mesa 5"), read from the join's own facts.
const AREA = id(400);
const T5 = id(405);
const T6 = id(406);
const T7 = id(407);
const HOST = id(500);
const SOURCE = id(501);

const joinEvent = (data: Record<string, unknown>): OrderEvent =>
  ({
    id: id(900),
    kind: 'merged_in',
    at: '2026-12-13T18:05:00Z',
    by: id(300),
    device_id: id(900),
    data: { from_order_id: SOURCE, line_count: 1, ...data },
  }) as unknown as OrderEvent;

const host = (data: Record<string, unknown> | null, extra: Partial<Order> = {}): Order => ({
  ...order(500),
  table_id: T5,
  events: data === null ? [] : [joinEvent(data)],
  ...extra,
});

async function floorOf(open: Order[], gone: Order[] = []) {
  const db = openTestDb();
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      areas: [{ id: AREA, location_id: LOCATION_ID, name: 'Salón', version: 1 }],
      tables: [
        { id: T5, area_id: AREA, label: '5', version: 1 },
        { id: T6, area_id: AREA, label: '6', version: 1 },
        { id: T7, area_id: AREA, label: '7', version: 1 },
      ],
      open_orders: open,
      shift_orders: gone,
    }),
  );
  const floor = await readFloor(db);
  const by = (tableId: string) => floor.areas[0]?.tables.find((t) => t.table.id === tableId);
  return { floor, by };
}

describe('the tables a join took in', () => {
  it('reads them from the join event of the bill that stays', () => {
    expect(absorbedTableIds(host({ from_table_ids: [T6] }))).toEqual([T6]);
    // A chained join lists the tables of the bill it took in, and the ones that one had taken.
    expect(absorbedTableIds(host({ from_table_ids: [T6, T7] }))).toEqual([T6, T7]);
    // The bill's own table, a repeat and a non-id are not "another table".
    expect(absorbedTableIds(host({ from_table_ids: [T5, T6, T6.toUpperCase(), 'x', 7] }))).toEqual([
      T6,
    ]);
    expect(absorbedTableIds(host(null))).toEqual([]);
    expect(absorbedTableIds(host({}))).toEqual([]);
  });
});

describe('a joined table on the floor', () => {
  it('is held by the bill that took it in, with no order of its own', async () => {
    const { by } = await floorOf([host({ from_table_ids: [T6] })]);
    expect(by(T6)?.orders).toEqual([]);
    expect(by(T6)?.joinedInto?.order.id).toBe(HOST);
    expect(by(T6)?.joinedInto?.table.label).toBe('5');
    expect(by(T6)?.joinedInto?.since).toBe(Date.parse('2026-12-13T18:05:00Z') * 1000);
    expect(by(T5)?.orders.map((o) => o.id)).toEqual([HOST]);
    expect(by(T5)?.joinedInto).toBeUndefined();
    expect(by(T5)?.holds?.map((t) => t.label)).toEqual(['6']);
    expect(by(T7)?.joinedInto).toBeUndefined();
    expect(by(T7)?.holds).toBeUndefined();
  });

  it('reads an older join (no table ids in its event) from the bill this tablet still holds', async () => {
    const source = {
      ...order(501, 'cancelled'),
      table_id: T6,
      merged_into_order_id: HOST,
    } as Order;
    const { by } = await floorOf([host({})], [source]);
    expect(by(T6)?.joinedInto?.order.id).toBe(HOST);
    expect(by(T5)?.holds?.map((t) => t.label)).toEqual(['6']);
  });

  it('dates a table taken in through a chain by its own join, as the server does', async () => {
    const early = Date.parse('2026-12-13T18:01:00Z') * 1000;
    const { by } = await floorOf([
      host({
        from_table_ids: [T6, T7],
        from_table_at_us: { [T6]: Date.now() * 1000, [T7]: early },
      }),
    ]);
    expect(by(T7)?.joinedInto?.since).toBe(early);
  });

  it('still finds a table an older tablet joined behind a newer join', async () => {
    // The newer event names only Mesa 6; Mesa 7 was joined into Mesa 6 by an older tablet.
    const six = {
      ...order(501, 'cancelled'),
      table_id: T6,
      merged_into_order_id: HOST,
      events: [{ ...joinEvent({ from_order_id: id(503) }), id: id(901) }],
    } as Order;
    const seven = {
      ...order(503, 'cancelled'),
      table_id: T7,
      merged_into_order_id: SOURCE,
    } as Order;
    const { by } = await floorOf([host({ from_table_ids: [T6] })], [six, seven]);
    expect(by(T7)?.joinedInto?.order.id).toBe(HOST);
    expect(by(T5)?.holds?.map((t) => t.label)).toEqual(['6', '7']);
  });

  it('is plain again when the bill that took it in is no longer open', async () => {
    const closed = host({ from_table_ids: [T6] }, { status: 'closed' });
    const { by } = await floorOf([], [closed]);
    expect(by(T6)?.joinedInto).toBeUndefined();
    expect(by(T6)?.orders).toEqual([]);
  });

  it('keeps an order another tablet opened on it, and says the table is joined', async () => {
    const stale = { ...order(502), table_id: T6 } as Order;
    const { by } = await floorOf([host({ from_table_ids: [T6] }), stale]);
    expect(by(T6)?.orders.map((o) => o.id)).toEqual([id(502)]);
    expect(by(T6)?.joinedInto?.order.id).toBe(HOST);
  });

  it('ignores a table of another place or an archived one', async () => {
    const elsewhere = id(499);
    const { by } = await floorOf([host({ from_table_ids: [elsewhere] })]);
    expect(by(T5)?.holds).toBeUndefined();
  });
});
