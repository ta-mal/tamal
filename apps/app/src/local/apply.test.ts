import { type CashMovement, centavos, type Order, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot, clearLocal, readHeld } from './apply';
import { nextCashBatch } from './cashOutbox';
import {
  AGUA,
  ANA,
  GRINGA,
  id,
  LOCATION_ID,
  order,
  OTHER_LOCATION_ID,
  PASTOR,
  pullOf,
  shiftOf,
  snapshotOf,
  T0,
  TACOS,
} from './fixtures.testing';
import { readMenu, readPaymentShift } from './queries';

async function fresh() {
  const db = openTestDb();
  await migrate(db);
  return db;
}

describe('a snapshot into the local database', () => {
  it('stores the menu, the location and the cursor, and reads the menu back in order', async () => {
    const db = await fresh();
    expect(await readHeld(db)).toBeNull();
    await applySnapshot(db, snapshotOf());
    expect(await readHeld(db)).toEqual({ locationId: LOCATION_ID, cursor: '10' });
    const menu = await readMenu(db);
    expect(menu.map((c) => c.name)).toEqual(['Tacos', 'Bebidas']);
    expect(menu[0]?.items.map((i) => [i.name, i.price])).toEqual([
      ['Taco al pastor', 2500],
      ['Gringa', 6500],
    ]);
    expect(menu[1]?.items.map((i) => i.name)).toEqual(['Agua de horchata']);
  });

  it('never keeps a PIN verifier: staff are stored without it', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const rows = await db.query(`SELECT doc FROM staff`);
    expect(rows).toHaveLength(1);
    const doc = JSON.parse(String(rows[0]?.doc)) as Record<string, unknown>;
    expect(doc.display_name).toBe(ANA.display_name);
    expect(doc.pin).toBeNull();
    expect(String(rows[0]?.doc)).not.toContain('aGFzaA');
  });

  it('a new snapshot replaces everything, also what another location left', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    await applySnapshot(
      db,
      snapshotOf({
        cursor: '3',
        location: { ...snapshotOf().location, id: OTHER_LOCATION_ID },
        menu_items: [GRINGA],
        open_orders: [],
      }),
    );
    expect(await readHeld(db)).toEqual({ locationId: OTHER_LOCATION_ID, cursor: '3' });
    expect((await readMenu(db)).flatMap((c) => c.items.map((i) => i.name))).toEqual(['Gringa']);
    expect(await db.query(`SELECT id FROM pos_order`)).toEqual([]);
  });

  it('hides archived items and empty categories, and says what is sold out', async () => {
    const db = await fresh();
    await applySnapshot(
      db,
      snapshotOf({
        menu_items: [
          { ...PASTOR, is_available: false },
          { ...GRINGA, is_active: false },
        ],
      }),
    );
    const menu = await readMenu(db);
    expect(menu.map((c) => c.name)).toEqual(['Tacos']);
    expect(menu[0]?.items.map((i) => [i.name, i.available])).toEqual([['Taco al pastor', false]]);
  });
});

describe('a page of a pull', () => {
  it('a price changed on the server shows up, with the new cursor', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    await applyPull(
      db,
      pullOf('11', { menu_items: { upserts: [{ ...PASTOR, price: centavos(2800) }] } }),
    );
    expect((await readMenu(db))[0]?.items[0]?.price).toBe(2800);
    expect((await readHeld(db))?.cursor).toBe('11');
  });

  it('adds, deletes and replaces rows of every kind, and applying it twice changes nothing', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const page = pullOf('12', {
      menu_items: { upserts: [{ ...AGUA, name: 'Agua de jamaica' }], deleted_ids: [GRINGA.id] },
      menu_categories: { upserts: [{ ...TACOS, name: 'Tacos de la casa' }] },
      staff: { upserts: [{ ...ANA, display_name: 'Ana María' }] },
      orders: [order(500, 'closed'), order(501)],
    });
    await applyPull(db, page);
    const once = await db.query(`SELECT id, doc FROM menu_item ORDER BY id`);
    await applyPull(db, page);
    expect(await db.query(`SELECT id, doc FROM menu_item ORDER BY id`)).toEqual(once);
    const menu = await readMenu(db);
    expect(menu.map((c) => c.name)).toEqual(['Tacos de la casa', 'Bebidas']);
    expect(menu.flatMap((c) => c.items.map((i) => i.name))).toEqual([
      'Taco al pastor',
      'Agua de jamaica',
    ]);
    const staff = await db.query(`SELECT name, doc FROM staff`);
    expect(staff[0]?.name).toBe('Ana María');
    expect(String(staff[0]?.doc)).not.toContain('aGFzaA');
    // Order 500 closed with no payment for an open shift: pruned (#675).
    expect(await db.query(`SELECT id, status FROM pos_order ORDER BY id`)).toEqual([
      { id: order(501).id, status: 'open' },
    ]);
  });

  it('prunes closed and cancelled orders paid into no open shift, as the snapshot would', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const REGISTER = id(700);
    const CLOSED_AT = '2026-12-13T20:00:00Z';
    const paidInto = (n: number, status: Order['status'], shiftId: string, at = T0): Order =>
      ({
        ...order(n, status),
        payments: [{ id: id(n + 1000), shift_id: shiftId, created_at: at }],
      }) as Order;
    const shift = (n: number, status: Shift['status'], device = REGISTER) =>
      ({
        id: id(n),
        status,
        device_id: device,
        close: status === 'closed' ? { at: CLOSED_AT } : null,
      }) as unknown as Shift;
    await applyPull(
      db,
      pullOf('11', {
        shifts: [shift(600, 'open'), shift(601, 'closed', id(701)), shift(602, 'closed')],
        orders: [
          order(510), // open: kept
          paidInto(511, 'closed', id(600)), // paid into the open shift: kept for its count
          paidInto(512, 'closed', id(601)), // by its closed shift's close: pruned
          order(514, 'cancelled'), // cancelled, never paid: pruned
          paidInto(516, 'closed', id(602), '2026-12-13T19:59:59Z'), // by the close: pruned
          // Its drawer may be an open shift, or one still to open (pos-core `drawer_of`), so a
          // snapshot may send it: kept while the device cannot tell.
          paidInto(513, 'closed', id(699)), // into a shift the device never saw
          paidInto(515, 'closed', id(602), '2026-12-13T20:00:00.0004+00:00'), // after the close
          paidInto(517, 'closed', id(601), '2026-12-13T21:00:00Z'), // another register's
        ],
      }),
    );
    const kept = async () =>
      (await db.query(`SELECT id FROM pos_order ORDER BY id`)).map((r) => r.id);
    expect(await kept()).toEqual([500, 510, 511, 513, 515, 517].map((n) => order(n).id));
    // The open shift closes in a later page: its orders go in the same transaction.
    await applyPull(db, pullOf('12', { shifts: [shift(600, 'closed')] }));
    expect(await kept()).toEqual([500, 510, 513, 515, 517].map((n) => order(n).id));
    // No shift open, and past the reach of any next drawer (pos-core `NEXT_DRAWER_REACH`).
    await applyPull(db, { ...pullOf('13'), server_time: '2026-12-29T21:00:01Z' });
    expect(await kept()).toEqual([order(500).id, order(510).id]);
  });

  it('keeps a late payment only for an open shift of its own register (#697)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const shift = (n: number, status: Shift['status'], device: string) =>
      ({
        id: id(n),
        status,
        device_id: device,
        close: status === 'closed' ? { at: '2026-12-13T20:00:00Z' } : null,
      }) as unknown as Shift;
    const late = (n: number, shiftId: string): Order =>
      ({
        ...order(n, 'closed'),
        payments: [{ id: id(n + 1000), shift_id: shiftId, created_at: '2026-12-13T21:00:00Z' }],
      }) as Order;
    // Past the 16-day mark of a payment at 21:00 on the 13th: only an open shift keeps it.
    const later = { ...pullOf('11'), server_time: '2026-12-30T00:00:00Z' };
    await applyPull(db, {
      ...later,
      changes: {
        shifts: [shift(600, 'closed', id(700)), shift(601, 'open', id(701))],
        orders: [late(530, id(600)), late(531, id(699))],
      },
    });
    const kept = async () =>
      (await db.query(`SELECT id FROM pos_order ORDER BY id`)).map((r) => r.id);
    // Order 530: its register (700) has no open shift, another does: pruned. Order 531 names a
    // shift the device does not hold, so any open shift may be its drawer: kept.
    expect(await kept()).toEqual([500, 531].map((n) => order(n).id));
    // The register 700 opens a shift: the late payment of 600 may be its drawer.
    await applyPull(db, {
      ...later,
      cursor: '12',
      changes: { shifts: [shift(602, 'open', id(700))], orders: [late(530, id(600))] },
    });
    expect(await kept()).toEqual([500, 530, 531].map((n) => order(n).id));
  });

  it('keeps a payment past 15 days, not past 16: the reach has a day of margin (#697)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const paidAt = (n: number, at: string): Order =>
      ({
        ...order(n, 'closed'),
        payments: [{ id: id(n + 1000), shift_id: id(699), created_at: at }],
      }) as Order;
    await applyPull(db, {
      ...pullOf('11'),
      server_time: '2026-12-29T12:00:00Z',
      changes: {
        orders: [
          paidAt(540, '2026-12-13T21:00:00Z'), // 15.6 days before: kept (+1 would prune it)
          paidAt(541, '2026-12-12T21:00:00Z'), // 16.6 days before: pruned
        ],
      },
    });
    expect(
      (
        await db.query(`SELECT id FROM pos_order WHERE id IN (?, ?)`, [
          order(540).id,
          order(541).id,
        ])
      ).map((r) => r.id),
    ).toEqual([order(540).id]);
  });

  it('prunes a closed shift and its cash movements once old and named by no kept order (#697)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const closed = (n: number, at: string) =>
      ({ id: id(n), status: 'closed', device_id: id(700), close: { at } }) as unknown as Shift;
    const movement = (n: number, shiftId: string) =>
      ({ id: id(n), shift_id: shiftId }) as unknown as CashMovement;
    const named: Order = {
      ...order(550, 'closed'),
      payments: [{ id: id(1550), shift_id: id(651), created_at: '2026-12-01T20:00:00Z' }],
    } as Order;
    await applyPull(db, {
      ...pullOf('11'),
      server_time: '2026-12-30T00:00:00Z',
      changes: {
        shifts: [
          closed(650, '2026-12-01T20:00:00Z'), // old, unnamed: pruned
          closed(651, '2026-12-01T20:00:00Z'), // old, named by an order kept (drawer unknown)
          closed(652, '2026-12-20T20:00:00Z'), // recent: kept
          { id: id(653), status: 'open', device_id: id(700), close: null } as unknown as Shift,
        ],
        cash_movements: [movement(660, id(650)), movement(661, id(651)), movement(662, id(652))],
        orders: [named],
      },
    });
    const ids = async (table: string) =>
      (await db.query(`SELECT id FROM ${table} ORDER BY id`)).map((r) => r.id);
    expect(await ids('pos_shift')).toEqual([651, 652, 653].map((n) => id(n)));
    expect(await ids('pos_cash_movement')).toEqual([661, 662].map((n) => id(n)));
  });

  it('never prunes a shift or a cash movement the server has not confirmed (#748)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const closed = (n: number) =>
      ({
        id: id(n),
        status: 'closed',
        device_id: id(700),
        close: { at: '2026-12-01T20:00:00Z' },
      }) as unknown as Shift;
    const movement = (n: number, shiftId: string) =>
      ({ id: id(n), shift_id: shiftId }) as unknown as CashMovement;
    // 670: close waiting. 671: a movement waiting. 672: a movement waiting and refused.
    // 673: nothing waiting, its movement 683 confirmed: pruned. 674: its own movement 684 is not
    // waiting but shift 671's neighbour 685 is: another shift's movement never keeps this one.
    await applyPull(db, {
      ...pullOf('11'),
      server_time: '2026-12-02T00:00:00Z',
      changes: {
        shifts: [670, 671, 672, 673, 674].map(closed),
        cash_movements: [
          movement(680, id(670)),
          movement(681, id(671)),
          movement(682, id(672)),
          movement(683, id(673)),
          movement(684, id(674)),
        ],
      },
    });
    await db.batch([
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, 0)`,
        params: [id(670)],
      },
      { sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, 0)`, params: [id(681)] },
      {
        sql: `INSERT INTO cash_pending (movement_id, queued_at, refused) VALUES (?, 0, 'x')`,
        params: [id(682)],
      },
    ]);
    await applyPull(db, { ...pullOf('12'), server_time: '2026-12-30T00:00:00Z' });
    const ids = async (table: string) =>
      (await db.query(`SELECT id FROM ${table} ORDER BY id`)).map((r) => r.id);
    expect(await ids('pos_shift')).toEqual([670, 671, 672].map((n) => id(n)));
    expect(await ids('pos_cash_movement')).toEqual([680, 681, 682].map((n) => id(n)));
  });

  it('a snapshot or forgetting the location keeps the shift a waiting movement names (#748)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const closed = {
      id: id(690),
      status: 'closed',
      device_id: id(700),
      close: { at: '2026-12-13T20:00:00Z' },
    } as unknown as Shift;
    await applyPull(db, {
      ...pullOf('11'),
      changes: {
        shifts: [closed],
        cash_movements: [{ id: id(691), shift_id: id(690) } as unknown as CashMovement],
      },
    });
    await db.batch([
      { sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, 0)`, params: [id(691)] },
    ]);
    const held = async () => ({
      shifts: (await db.query(`SELECT id FROM pos_shift`)).length,
      movements: (await db.query(`SELECT id FROM pos_cash_movement`)).length,
    });
    await applySnapshot(db, snapshotOf());
    expect(await held()).toEqual({ shifts: 1, movements: 1 });
    await clearLocal(db);
    expect(await held()).toEqual({ shifts: 1, movements: 1 });
  });

  it('a snapshot that omits the shift a waiting movement names does not hold it as open (#755)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    // This device saw the shift open; another device closed it since, and the snapshot (every
    // open shift of the location) leaves it out.
    await applyPull(db, {
      ...pullOf('11'),
      changes: {
        shifts: [shiftOf(690)],
        cash_movements: [{ id: id(691), shift_id: id(690) } as unknown as CashMovement],
      },
    });
    await db.batch([
      { sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, 0)`, params: [id(691)] },
    ]);
    expect(await readPaymentShift(db, id(900))).not.toBeNull();
    await applySnapshot(db, snapshotOf());
    expect(await readPaymentShift(db, id(900))).toBeNull();
    // The cash push still finds the movement's location through the kept shift.
    const batch = await nextCashBatch(db, LOCATION_ID, Date.now());
    expect(batch?.movements.map((m) => m.id)).toEqual([id(691)]);
  });

  it("a snapshot keeps this device's own unpushed shift open (#755)", async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    await applyPull(db, { ...pullOf('11'), changes: { shifts: [shiftOf(690)] } });
    await db.batch([
      {
        sql: `INSERT INTO shift_pending (shift_id, rev, queued_at, refused) VALUES (?, 1, 0, 'x')`,
        params: [id(690)],
      },
    ]);
    await applySnapshot(db, snapshotOf());
    expect(await readPaymentShift(db, id(900))).toMatchObject({ id: id(690), status: 'open' });
  });

  it('a closed order paid into a stale shift stays like one paid into a shift the device never saw (#755)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    await applyPull(db, {
      ...pullOf('11'),
      changes: {
        shifts: [shiftOf(690)],
        cash_movements: [{ id: id(691), shift_id: id(690) } as unknown as CashMovement],
      },
    });
    await db.batch([
      { sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, 0)`, params: [id(691)] },
    ]);
    await applySnapshot(db, snapshotOf());
    const paid = {
      ...order(520, 'closed'),
      payments: [{ id: id(1520), shift_id: id(690), created_at: T0 }],
    } as Order;
    await applyPull(db, { ...pullOf('12'), changes: { orders: [paid] }, server_time: T0 });
    const kept = (await db.query(`SELECT id FROM pos_order`)).map((r) => r.id);
    expect(kept).toContain(paid.id);
  });

  it('a snapshot that brings the shift a waiting movement names replaces the kept copy (#755)', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    await applyPull(db, {
      ...pullOf('11'),
      changes: {
        shifts: [shiftOf(690)],
        cash_movements: [{ id: id(691), shift_id: id(690) } as unknown as CashMovement],
      },
    });
    await db.batch([
      { sql: `INSERT INTO cash_pending (movement_id, queued_at) VALUES (?, 0)`, params: [id(691)] },
    ]);
    await applySnapshot(db, snapshotOf({ open_shifts: [shiftOf(690)] }));
    expect(await readPaymentShift(db, id(900))).toMatchObject({ id: id(690), status: 'open' });
  });

  it('prunes only once the pull is caught up: a shift may come a page after its orders', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    const paid = {
      ...order(520, 'closed'),
      payments: [{ id: id(1520), shift_id: id(610), created_at: T0 }],
    } as Order;
    await applyPull(db, pullOf('11', { orders: [paid] }, true));
    const open = { id: id(610), status: 'open', device_id: id(700), close: null };
    await applyPull(db, pullOf('12', { shifts: [open as unknown as Shift] }));
    expect(await db.query(`SELECT id FROM pos_order WHERE id = ?`, [paid.id])).toHaveLength(1);
  });

  it('is refused whole on a device with no snapshot', async () => {
    const db = await fresh();
    await expect(applyPull(db, pullOf('1'))).rejects.toThrow(/snapshot/);
  });
});

describe('a payout of a waiter’s card tips (#1576)', () => {
  it('stays while the device keeps the order it paid a tip of, though its shift went', async () => {
    const db = await fresh();
    const tipped = {
      ...order(530),
      payments: [{ id: id(1530), method: 'card', tip: 700, shift_id: id(690), created_at: T0 }],
    } as Order;
    const of = (n: number, kind: CashMovement['kind'], covers?: string[]) =>
      ({
        id: id(n),
        shift_id: id(699), // a drawer this device does not hold
        kind,
        amount: centavos(700),
        reason_code: 'waiter_card_tips',
        from_staff_id: ANA.id,
        ...(covers === undefined ? {} : { covers_payment_ids: covers }),
        created_at: T0,
        created_by: ANA.id,
        device_id: id(900),
      }) as CashMovement;
    await applySnapshot(
      db,
      snapshotOf({
        open_orders: [tipped],
        cash_movements: [
          of(701, 'tip_payout', [id(1530)]),
          of(702, 'tip_payout', [id(1999)]), // a tip of an order no longer here
          of(703, 'cash_out'),
        ],
      }),
    );
    await applyPull(db, { ...pullOf('11'), server_time: T0 });
    const kept = (await db.query(`SELECT id FROM pos_cash_movement ORDER BY id`)).map((r) => r.id);
    expect(kept).toEqual([id(701)]);
  });
});

describe('forgetting the location', () => {
  it('leaves nothing behind: no menu, no orders, no cursor', async () => {
    const db = await fresh();
    await applySnapshot(db, snapshotOf());
    await clearLocal(db);
    expect(await readHeld(db)).toBeNull();
    for (const table of ['menu_item', 'menu_category', 'staff', 'pos_order', 'local_state']) {
      expect(await db.query(`SELECT * FROM ${table}`)).toEqual([]);
    }
  });
});
