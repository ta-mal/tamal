import type { Permission, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';
import { noteServerTime, resetServerClock, stampNow, startStamping } from './serverClock';
import { forgetSeenBills, joinMode, OTHER_TABLET_WAIT_MS } from './tableJoin';

/**
 * TM-2153 (skeptic review): the band's "Unir" reads the maker's wait (#1431) on this tablet's own
 * clock (`joinMode(..., Date.now())`), while the join itself runs on the stamping clock
 * (`stampNow`). The wait must be counted on one clock on both sides, or a tablet hours off
 * either never joins another tablet's bill or joins it before its maker had its time.
 */

const PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay'];
const TABLE = id(401);
const OTHER = id(402);
const DEVICE_A = id(900);
const DEVICE_B = id(901);
const TABLET = Date.parse('2026-12-13T18:00:00Z');
const HOUR = 3_600_000;
const COCINA: Station = {
  id: id(701),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const shift: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: DEVICE_A,
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

afterEach(() => {
  forgetSeenBills();
  resetServerClock();
  vi.useRealTimers();
});

/** A tablet whose own clock is `gapMs` away from the server's, stamping on the server's. */
async function skewedTablets(gapMs: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: TABLET });
  noteServerTime(new Date(TABLET - gapMs).toISOString(), TABLET);
  startStamping();
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [{ ...PASTOR, station_id: COCINA.id }],
      open_shifts: [shift],
      tables: [
        { id: TABLE, area_id: id(400), label: '6', version: 1 },
        { id: OTHER, area_id: id(400), label: '7', version: 1 },
      ],
      open_orders: [],
    }),
  );
  const make = (deviceId: string) =>
    createOrderCommands(
      () => Promise.resolve(db),
      {
        staffId: ANA.id,
        deviceId,
        folioPrefix: deviceId === DEVICE_A ? 'A' : 'B',
        permissions: PERMISSIONS,
      },
      stampNow, // what the app passes (`useDeviceOrderCommands`)
      () => driver,
    );
  const a = make(DEVICE_A);
  const b = make(DEVICE_B);
  const older = await a.addDish(
    { orderId: null, tableId: TABLE },
    { menuItemId: PASTOR.id, qty: 1 },
  );
  // Tablet B's bill on table 6, as if it had opened it before it knew about A's.
  const made = await b.addDish(
    { orderId: null, tableId: OTHER },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const doc = { ...made, table_id: TABLE, table_label: '6' };
  await db.batch([
    {
      sql: `UPDATE pos_order SET table_id = ?, doc = ? WHERE id = ?`,
      params: [TABLE, JSON.stringify(doc), made.id],
    },
  ]);
  /** What the band on tablet A decides, as `useJoinBills` asks it: on the tablet's own clock. */
  const band = async () => {
    const both = [await readOrder(db, older.id), await readOrder(db, made.id)];
    return joinMode(
      both.filter((order) => order !== null),
      DEVICE_A,
      Date.now(),
    );
  };
  return { a, older, band };
}

describe('"Unir" counts the maker’s wait on one clock (TM-2153)', () => {
  it('a tablet 2 h ahead of the server joins another tablet’s bill once the maker had its time', async () => {
    const { a, older, band } = await skewedTablets(2 * HOUR);
    expect(await band()).toBe('wait');
    vi.setSystemTime(TABLET + OTHER_TABLET_WAIT_MS + 1000);
    expect(await band()).toBe('tap');
    expect(await a.joinTableBills(TABLE, 'tap')).toBe(older.id);
  });

  it('a tablet 2 h behind the server still leaves the bill to its maker for the wait', async () => {
    const { a, older, band } = await skewedTablets(-2 * HOUR);
    expect(await band()).toBe('wait');
    expect(await a.joinTableBills(TABLE, 'tap')).toBeNull();
    vi.setSystemTime(TABLET + OTHER_TABLET_WAIT_MS + 1000);
    expect(await a.joinTableBills(TABLE, 'tap')).toBe(older.id);
  });
});
