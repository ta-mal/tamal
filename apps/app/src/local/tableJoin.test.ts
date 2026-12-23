import type { Order, Permission, Shift, Station } from '@tamal/api-client';
import { centavos } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import type { PrintDriver } from '../print/queue';
import { readOrder } from './queries';
import { foldsFreely, joinMode, OTHER_TABLET_WAIT_MS, planJoin } from './tableJoin';

const PERMISSIONS: Permission[] = ['pos.sell', 'pos.pay'];
const TABLE = id(401);
const OTHER = id(402);
const DEVICE_A = id(900);
const DEVICE_B = id(901);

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

/** Two tablets over one local database: the test stands in for the pull that brings the other's bill. */
async function tablets() {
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
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const make = (deviceId: string) =>
    createOrderCommands(
      () => Promise.resolve(db),
      {
        staffId: ANA.id,
        deviceId,
        folioPrefix: deviceId === DEVICE_A ? 'A' : 'B',
        permissions: PERMISSIONS,
      },
      () => (clock += 1000),
      () => driver,
    );
  const a = make(DEVICE_A);
  const b = make(DEVICE_B);
  /** Tablet B's bill on table 6, as if it had opened it before it knew about A's. */
  const billOfB = async (qty: number, guests?: number) => {
    const made = await b.addDish(
      { orderId: null, tableId: OTHER, ...(guests === undefined ? {} : { guests }) },
      { menuItemId: PASTOR.id, qty },
    );
    const doc = { ...made, table_id: TABLE, table_label: '6' };
    await db.batch([
      {
        sql: `UPDATE pos_order SET table_id = ?, doc = ? WHERE id = ?`,
        params: [TABLE, JSON.stringify(doc), made.id],
      },
    ]);
    return doc;
  };
  const open = async () => {
    const rows = await db.query(`SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`, [
      TABLE,
    ]);
    return rows.length;
  };
  /** Tablet A's bill on table 6. */
  const billOfA = (qty: number, guests?: number) =>
    a.addDish(
      { orderId: null, tableId: TABLE, ...(guests === undefined ? {} : { guests }) },
      { menuItemId: PASTOR.id, qty },
    );
  /** Lets `ms` go by on both tablets' clocks. */
  const later = (ms: number) => {
    clock += ms;
  };
  return { db, a, b, billOfA, billOfB, open, later };
}

const lines = (order: Order | null) => (order?.lines ?? []).filter((line) => line.void == null);

describe('two bills on one table join by themselves (#1259)', () => {
  it('the tablet that made the newer bill folds it into the older one: no dish lost, none twice', async () => {
    const { db, a, b, billOfA, billOfB, open } = await tablets();
    const first = await billOfA(2);
    const second = await billOfB(3);
    expect(await open()).toBe(2);

    // The tablet of the older bill does nothing: only the newer bill's tablet joins it.
    expect(await a.joinTableBills(TABLE, 'auto')).toBeNull();
    expect(await open()).toBe(2);

    expect(await b.joinTableBills(TABLE, 'auto')).toBe(first.id);
    expect(await b.joinTableBills(TABLE, 'auto')).toBeNull();
    expect(await open()).toBe(1);
    const stays = await readOrder(db, first.id);
    expect(
      lines(stays)
        .map((line) => line.qty)
        .sort(),
    ).toEqual(['2', '3']);
    expect(stays?.totals.total).toBe(first.totals.total + second.totals.total);
    const gone = await readOrder(db, second.id);
    expect(gone).toMatchObject({ status: 'cancelled', merged_into_order_id: first.id });
    // The audit trail says nobody tapped Unir.
    expect(gone?.events?.find((event) => event.kind === 'merged_out')?.data).toMatchObject({
      automatic: true,
    });
    expect(stays?.events?.find((event) => event.kind === 'merged_in')?.data).toMatchObject({
      automatic: true,
    });
  });

  it('an older bill with a payment stays and the newer one folds into it, the payment untouched', async () => {
    const { db, a, b, billOfA, billOfB, open } = await tablets();
    const older = await billOfA(1);
    const newer = await billOfB(2);
    const paid = await a.pay(older.id, {
      checkId: older.checks[0]?.id ?? '',
      method: 'cash',
      amount: 1000,
      tip: 0,
      tendered: 1000,
    });
    expect(await a.joinTableBills(TABLE, 'auto')).toBeNull();
    expect(await b.joinTableBills(TABLE, 'auto')).toBe(older.id);
    expect(await open()).toBe(1);
    const stays = await readOrder(db, older.id);
    expect(stays?.payments).toEqual(paid.payments);
    expect(stays?.totals.paid).toBe(paid.totals.paid);
    expect(stays?.totals.total).toBe(older.totals.total + newer.totals.total);
    expect((await readOrder(db, newer.id))?.merged_into_order_id).toBe(older.id);
  });

  it('a newer bill with a payment never folds, and the older one never folds into it', async () => {
    const { a, b, billOfA, billOfB, open } = await tablets();
    const older = await billOfA(1);
    const newer = await billOfB(2);
    await b.pay(newer.id, {
      checkId: newer.checks[0]?.id ?? '',
      method: 'cash',
      amount: 1000,
      tip: 0,
      tendered: 1000,
    });
    // If a tablet that had not pulled the payment folded the other way, both bills could end
    // cancelled: the oldest bill stays whatever is paid, and a paid bill is left to the sheet.
    expect(await a.joinTableBills(TABLE, 'auto')).toBeNull();
    expect(await b.joinTableBills(TABLE, 'auto')).toBeNull();
    expect(await open()).toBe(2);
    expect(older.id).not.toBe(newer.id);
  });

  it('the party two tablets opened is counted once: the larger count of guests, not the sum', async () => {
    const { db, b, billOfA, billOfB } = await tablets();
    const first = await billOfA(1, 4);
    await billOfB(1, 4);
    await b.joinTableBills(TABLE, 'auto');
    expect((await readOrder(db, first.id))?.guests).toBe(4);
  });

  it('a bill with sent dishes joins by itself too, marked automatic, with no manager (#1271)', async () => {
    const { db, a, b, billOfA, billOfB, open } = await tablets();
    const first = await billOfA(1);
    const newer = await billOfB(1);
    await a.sendOrder(first.id);
    await b.sendOrder(newer.id);
    expect(await b.joinTableBills(TABLE, 'auto')).toBe(first.id);
    expect(await open()).toBe(1);
    const stays = await readOrder(db, first.id);
    expect(lines(stays)).toHaveLength(2);
    expect(stays?.events?.find((event) => event.kind === 'merged_in')?.data).toMatchObject({
      automatic: true,
    });
    const folded = await readOrder(db, newer.id);
    expect(folded?.events?.find((event) => event.kind === 'merged_out')?.data).toMatchObject({
      automatic: true,
    });
    const voids = (folded?.lines ?? []).map((line) => line.void);
    expect(voids.every((v) => v != null && v.authorized_by == null)).toBe(true);
  });

  it('a tap on a join of sent dishes is marked automatic too: the server accepts it only so', async () => {
    const { db, b, billOfA, billOfB } = await tablets();
    const first = await billOfA(1);
    const newer = await billOfB(1);
    await b.sendOrder(newer.id);
    expect(await b.joinTableBills(TABLE, 'tap')).toBe(first.id);
    const stays = await readOrder(db, first.id);
    expect(stays?.events?.find((event) => event.kind === 'merged_in')?.data).toMatchObject({
      automatic: true,
    });
  });

  it('"Unir" folds only the bills this tablet made: a bill is never folded by two tablets', async () => {
    const { db, a, b, billOfA, billOfB, open } = await tablets();
    const older = await billOfA(1);
    const newer = await billOfB(1);
    // A's tap leaves B's bill to B: if both folded it, its dish would be copied twice.
    expect(await a.joinTableBills(TABLE, 'tap')).toBeNull();
    expect(await open()).toBe(2);
    expect(await b.joinTableBills(TABLE, 'tap')).toBe(older.id);
    expect(await open()).toBe(1);
    const stays = await readOrder(db, older.id);
    expect(lines(stays)).toHaveLength(2);
    expect(stays?.totals.total).toBe(older.totals.total + newer.totals.total);
    // A tap is not logged as automatic.
    expect(stays?.events?.find((event) => event.kind === 'merged_in')?.data).not.toHaveProperty(
      'automatic',
    );
  });
});

describe('a bill its own tablet never joins is joined by any tablet that holds both (#1431)', () => {
  it('"Unir" on another tablet folds the maker’s bill once the maker has had its time, and only then', async () => {
    const { db, a, billOfA, billOfB, open, later } = await tablets();
    const older = await billOfA(1);
    const newer = await billOfB(2);
    expect(await a.joinTableBills(TABLE, 'tap')).toBeNull(); // the maker still has its time
    later(OTHER_TABLET_WAIT_MS + 1000);
    // The tablet's own tidy-up never takes another tablet's bill: only a person's tap does.
    expect(await a.joinTableBills(TABLE, 'auto')).toBeNull();
    expect(await a.joinTableBills(TABLE, 'tap')).toBe(older.id);
    expect(await open()).toBe(1);
    const stays = await readOrder(db, older.id);
    expect(
      lines(stays)
        .map((line) => line.qty)
        .sort(),
    ).toEqual(['1', '2']);
    expect(stays?.totals.total).toBe(older.totals.total + newer.totals.total);
    expect(await a.joinTableBills(TABLE, 'tap')).toBeNull(); // nothing left to fold: no second copy
    expect(lines(await readOrder(db, older.id))).toHaveLength(2);
  });

  it('the band waits for the maker, then offers the button on any tablet', async () => {
    const { billOfA, billOfB } = await tablets();
    const older = await billOfA(1);
    const newer = await billOfB(1);
    // This tablet's own clock, from when it first saw the bill: the instants the maker wrote
    // (here a clock minutes off, either way) decide nothing.
    const t0 = Date.parse(newer.opened_at) + 10 * 60_000;
    const skewed = { ...newer, opened_at: new Date(t0 + 3_600_000).toISOString() };
    expect(joinMode([older, skewed], DEVICE_A, t0)).toBe('wait');
    expect(joinMode([older, skewed], DEVICE_A, t0 + 1000)).toBe('wait');
    expect(joinMode([older, skewed], DEVICE_A, t0 + OTHER_TABLET_WAIT_MS + 1000)).toBe('tap');
    expect(joinMode([older, skewed], DEVICE_B, t0)).toBe('tap'); // the maker's own is never held back
    // A dish added to the waiting bill gives its maker a fresh time.
    const first = (newer.lines ?? [])[0];
    if (first === undefined) throw new Error('the bill has a dish');
    const touched = { ...skewed, lines: [...(newer.lines ?? []), { ...first, id: id(999) }] };
    const t1 = t0 + OTHER_TABLET_WAIT_MS + 2000;
    expect(joinMode([older, touched], DEVICE_A, t1)).toBe('wait');
    expect(joinMode([older, touched], DEVICE_A, t1 + OTHER_TABLET_WAIT_MS + 1000)).toBe('tap');
  });

  it('two tablets that fold the same bill into the same one write the same dishes and events', async () => {
    const one = await tablets();
    const older = await one.billOfA(1);
    const newer = await one.billOfB(2);
    // A second tablet holds the same two bills (what the pull brought it).
    const two = await tablets();
    for (const doc of [older, newer]) {
      await two.db.batch([
        {
          sql: `INSERT INTO pos_order (id, status, table_id, doc) VALUES (?, 'open', ?, ?)`,
          params: [doc.id, TABLE, JSON.stringify(doc)],
        },
      ]);
    }
    expect(await one.b.joinTableBills(TABLE, 'auto')).toBe(older.id);
    expect(await two.a.joinTableBills(TABLE, 'tap')).toBeNull();
    two.later(OTHER_TABLET_WAIT_MS + 1000);
    expect(await two.a.joinTableBills(TABLE, 'tap')).toBe(older.id);
    const [byMaker, byOther] = [
      await readOrder(one.db, older.id),
      await readOrder(two.db, older.id),
    ];
    const ids = (order: Order | null) => [
      ...(order?.lines ?? []).map((line) => line.id).sort(),
      ...(order?.events ?? []).filter((e) => e.kind === 'merged_in').map((e) => e.id),
    ];
    expect(ids(byOther)).toEqual(ids(byMaker));
    const gone = (db: typeof one.db) => readOrder(db, newer.id);
    const facts = async (db: typeof one.db) => {
      const order = await gone(db);
      return {
        events: (order?.events ?? [])
          .filter((e) => e.kind === 'merged_out' || e.kind === 'cancelled')
          .map((e) => [e.id, e.at]),
        voids: (order?.lines ?? []).map((line) => [line.id, line.void?.at]),
        copies: (await readOrder(db, older.id))?.lines?.map((line) => [line.id, line.created_at]),
      };
    };
    // Same ids and the same instants, though the second tablet's clock is 21 seconds later.
    expect(await facts(two.db)).toEqual(await facts(one.db));
  });
});

describe('which bills join (#1259)', () => {
  const base = async () => {
    const { billOfA, billOfB } = await tablets();
    const older = await billOfA(1);
    const newer = await billOfB(1);
    return { older, newer };
  };

  it('the oldest survives when none is paid; fewer than two bills is nothing', async () => {
    const { older, newer } = await base();
    const plan = planJoin([newer, older]);
    expect(plan?.survivor.id).toBe(older.id);
    expect(plan?.folded.map((order) => order.id)).toEqual([newer.id]);
    expect(joinMode([newer, older], DEVICE_B)).toBe('tap');
    expect(planJoin([older])).toBeNull();
  });

  it('a discount, a split or two paid bills leave everything to a person', async () => {
    const { older, newer } = await base();
    const payment = { id: id(1), amount: 100 } as unknown as NonNullable<Order['payments']>[number];
    const discount = { kind: 'courtesy' } as unknown as NonNullable<Order['discount']>;
    expect(planJoin([older, { ...newer, discount }])).toBeNull();
    expect(planJoin([older, { ...newer, split_mode: 'equal' }])).toBeNull();
    expect(
      planJoin([
        { ...older, payments: [payment] },
        { ...newer, payments: [payment] },
      ]),
    ).toBeNull();
  });

  it('the oldest stays whatever is paid: a payment never turns the direction around', async () => {
    const { older, newer } = await base();
    const payment = { id: id(1), amount: 100 } as unknown as NonNullable<Order['payments']>[number];
    const olderPaid = planJoin([{ ...older, payments: [payment] }, newer]);
    expect(olderPaid?.survivor.id).toBe(older.id);
    expect(olderPaid?.folded.map((order) => order.id)).toEqual([newer.id]);
    expect(planJoin([older, { ...newer, payments: [payment] }])).toBeNull();
  });

  const sentOf = (order: Order): Order => ({
    ...order,
    lines: (order.lines ?? []).map((line) => ({ ...line, sent_at: T0 })),
  });
  const minutesLater = (order: Order, minutes: number): Order => ({
    ...order,
    opened_at: new Date(Date.parse(order.opened_at) + minutes * 60_000).toISOString(),
  });
  const payment = { id: id(1), amount: 100 } as unknown as NonNullable<Order['payments']>[number];

  it('a sent dish folds freely only for bills of one table opened within 5 minutes, none paid, discounted or split (#1271)', async () => {
    const { older, newer } = await base();
    const sent = sentOf(newer);
    expect(foldsFreely(sent, older)).toBe(true);
    expect(joinMode([older, sent], DEVICE_B)).toBe('tap');
    const apart = (minutes: number): Order =>
      sentOf({ ...minutesLater(older, minutes), id: newer.id });
    expect(foldsFreely(apart(5), older)).toBe(true);
    // otherwise it needs the sheet and a PIN, as before
    expect(foldsFreely(apart(5.1), older)).toBe(false);
    expect(foldsFreely(sent, { ...older, table_id: OTHER })).toBe(false);
    expect(foldsFreely(sent, { ...older, table_id: null })).toBe(false);
    expect(foldsFreely(sent, { ...older, payments: [payment] })).toBe(false);
    expect(foldsFreely({ ...sent, payments: [payment] }, older)).toBe(false);
    const courtesy = { kind: 'courtesy' } as unknown as NonNullable<Order['discount']>;
    expect(foldsFreely({ ...sent, discount: courtesy }, older)).toBe(false);
    expect(foldsFreely(sent, { ...older, discount: courtesy })).toBe(false);
    expect(foldsFreely(sent, { ...older, split_mode: 'equal' })).toBe(false);
    expect(joinMode([older, minutesLater(sent, 6)], DEVICE_B)).toBe('sheet');
    // a bill that was reopened needs a manager for its cancel
    expect(foldsFreely({ ...sent, reopen_count: 1 }, older)).toBe(false);
  });

  it('a bill whose ticket failed to print does not fold freely: its dish may be on paper', async () => {
    const { older, newer } = await base();
    const event = {
      id: id(5),
      kind: 'print_failed' as const,
      at: T0,
      by: ANA.id,
      authorized_by: null,
      device_id: DEVICE_B,
      reason_code: null,
      note: null,
      data: {},
    };
    const failed: Order = { ...newer, events: [...(newer.events ?? []), event] };
    expect(foldsFreely(failed, older)).toBe(false);
  });

  it('Unir folds the maker’s own bill; the other tablet waits for it; a PIN case opens the sheet', async () => {
    const { older, newer } = await base();
    expect(joinMode([older, newer], DEVICE_B)).toBe('tap');
    expect(joinMode([older, newer], DEVICE_A, Date.parse(newer.opened_at) + 1000)).toBe('wait');
    const late = sentOf(minutesLater(newer, 6));
    expect(joinMode([older, late], DEVICE_A)).toBe('sheet');
    expect(joinMode([older, late], DEVICE_B)).toBe('sheet');
  });
});
