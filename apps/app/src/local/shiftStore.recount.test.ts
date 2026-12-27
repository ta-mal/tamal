import { centavos, type PosStaff, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import {
  createShiftCommands,
  readCashDesk,
  readLastClosedShift,
  readRecountBlock,
  type ShiftCommands,
} from './shiftStore';
import { mayRecount, standingCount } from './shiftRules';

// #175: a closed shift's drawer counted again. The closer, or a person who may reopen, says why.
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const CARLA: PosStaff = { ...BETO, id: id(302), display_name: 'Carla' };
const MAYA: PosStaff = {
  ...BETO,
  id: id(303),
  display_name: 'Maya',
  role: 'manager',
  permissions: [...BETO.permissions, 'pos.reopen'],
};
const DEVICE = id(900);
const COUNT = [{ denomination: centavos(50000), count: 2 }]; // $1,000.00

async function tablet(clock: () => number) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO, CARLA, MAYA], open_orders: [] }));
  const plain = (who: PosStaff) =>
    createShiftCommands(() => Promise.resolve(db), { staffId: who.id, deviceId: DEVICE }, clock);
  // #175: Beto closes these shifts and saw their result, so Maya's PIN goes with each of his
  // recounts (`shiftStore.recountPin.test.ts` tests the PIN itself).
  const as = (who: PosStaff): ShiftCommands => {
    const commands = plain(who);
    if (who.id !== BETO.id) return commands;
    const keys = { proofKey: crypto.getRandomValues(new Uint8Array(32)) };
    return {
      ...commands,
      recount: (shiftId, input) =>
        commands.recount(shiftId, { approval: { staffId: MAYA.id, keys }, ...input }),
    };
  };
  return { db, as };
}

const failed = (): never => {
  throw new Error('the shift has no close');
};

const stepping = () => {
  let now = Date.parse('2026-12-13T18:00:00Z');
  return () => (now += 1000);
};

async function closedWith(counted = [{ denomination: centavos(50000), count: 1 }]) {
  const t = await tablet(stepping());
  await t.as(BETO).open(100000);
  const closed = await t.as(BETO).close({ counted, note: null });
  await confirmed(t.db, closed.id); // the server has the close: a recount may follow it
  return { ...t, closed };
}

/** The server confirmed the shift's push: it no longer waits in the outbox. */
const confirmed = async (db: Awaited<ReturnType<typeof tablet>>['db'], shiftId: string) => {
  await db.query(`DELETE FROM shift_pending WHERE shift_id = ?`, [shiftId]);
};

const docOf = async (db: Awaited<ReturnType<typeof tablet>>['db'], shiftId: string) => {
  const [row] = await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [shiftId]);
  return JSON.parse(String(row?.doc)) as Shift;
};

describe('counting a closed shift again (#175)', () => {
  it('the closer recounts: the new count, the reason and a later time replace the close on the tablet and wait to be pushed', async () => {
    const { db, as, closed } = await closedWith(); // $500 counted of $1,000 expected
    expect(closed.close?.difference).toBe(-50000);

    const again = await as(BETO).recount(closed.id, { counted: COUNT, reason: 'Faltó un billete' });

    expect(again.close).toMatchObject({
      by: BETO.id,
      counted_cash: 100000,
      expected_cash: 100000,
      difference: 0,
      recount_reason: 'Faltó un billete',
    });
    expect(Date.parse(again.close?.at ?? '')).toBeGreaterThan(Date.parse(closed.close?.at ?? ''));
    expect((await docOf(db, closed.id)).close?.counted_cash).toBe(100000);
    const [after] = await db.query(`SELECT rev FROM shift_pending WHERE shift_id = ?`, [closed.id]);
    expect(Number(after?.rev)).toBeGreaterThan(0); // waiting to be pushed
  });

  it('refuses while the server has not confirmed the close it follows: a recount alone would hide the first count', async () => {
    const t = await tablet(stepping());
    await t.as(BETO).open(100000);
    const closed = await t.as(BETO).close({ counted: COUNT, note: null });
    await expect(
      t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Ya' }),
    ).rejects.toMatchObject({ code: 'shift_unsent' });
    expect((await docOf(t.db, closed.id)).close?.recount_reason).toBeUndefined();
    await confirmed(t.db, closed.id);
    await t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Ya' });
    // The recount waits to be pushed: a second one waits for it.
    await expect(
      t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra' }),
    ).rejects.toMatchObject({ code: 'shift_unsent' });
  });

  it('the drawer should hold what the close was counted against, though the shift orders are gone', async () => {
    const t = await tablet(stepping());
    const orders = createOrderCommands(
      () => Promise.resolve(t.db),
      { staffId: BETO.id, deviceId: DEVICE, folioPrefix: 'A', permissions: BETO.permissions },
      stepping(),
    );
    await t.as(BETO).open(100000);
    const order = await orders.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    await orders.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 5000,
      tip: 0,
      tendered: 5000,
    });
    const closed = await t.as(BETO).close({ counted: COUNT, note: null });
    expect(closed.close?.expected_cash).toBe(105000);
    await confirmed(t.db, closed.id);
    await t.db.query(`DELETE FROM pos_order`); // a pull drops a closed shift's orders
    const again = await t.as(BETO).recount(closed.id, {
      counted: [
        { denomination: centavos(50000), count: 2 },
        { denomination: centavos(500), count: 10 },
      ],
      reason: 'Faltaban monedas',
    });
    expect(again.close).toMatchObject({
      expected_cash: 105000,
      counted_cash: 105000,
      difference: 0,
      opening_float: 100000,
    });
  });

  it('#1028: cash taken into the drawer after the close is in what the recount is counted against', async () => {
    const t = await tablet(stepping());
    const orders = createOrderCommands(
      () => Promise.resolve(t.db),
      { staffId: BETO.id, deviceId: DEVICE, folioPrefix: 'A', permissions: BETO.permissions },
      stepping(),
    );
    await t.as(BETO).open(100000);
    const order = await orders.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    const paid = await orders.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 5000,
      tip: 0,
      tendered: 5000,
    });
    const closed = await t.as(BETO).close({ counted: COUNT, note: null }); // sum: 105000
    await confirmed(t.db, closed.id);
    // The sale was paid on the close's sum; a second payment of 30.00 and 2.00 tip came after it
    const first = paid.payments?.[0];
    if (first === undefined) throw new Error('the order has no payment');
    const late = {
      ...first,
      id: id(777),
      amount: centavos(3000),
      tip: centavos(200),
      created_at: new Date(Date.parse(closed.close?.at ?? '') + 5000).toISOString(),
    };
    await t.db.query(`UPDATE pos_order SET doc = ? WHERE id = ?`, [
      JSON.stringify({ ...paid, payments: [first, late] }),
      paid.id,
    ]);
    const again = await t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Faltaba' });
    expect(again.close).toMatchObject({ expected_cash: 108200, difference: -8200 });
  });

  it('#1028: a payment stamped after the close time that the close already summed is not added again', async () => {
    const t = await tablet(stepping());
    const orders = createOrderCommands(
      () => Promise.resolve(t.db),
      { staffId: BETO.id, deviceId: DEVICE, folioPrefix: 'A', permissions: BETO.permissions },
      stepping(),
    );
    await t.as(BETO).open(100000);
    const order = await orders.addDish(
      { orderId: null, tableId: id(401) },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    const paid = await orders.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 5000,
      tip: 0,
      tendered: 5000,
    });
    // a waiter tablet whose clock runs ahead took it: stamped a minute after this tablet's now
    const [first] = paid.payments ?? [];
    if (first === undefined) throw new Error('the order has no payment');
    const ahead = new Date(Date.parse(first.created_at) + 60_000).toISOString();
    await t.db.query(`UPDATE pos_order SET doc = ? WHERE id = ?`, [
      JSON.stringify({ ...paid, payments: [{ ...first, created_at: ahead }] }),
      paid.id,
    ]);
    const closed = await t.as(BETO).close({ counted: COUNT, note: null });
    expect(closed.close?.expected_cash).toBe(105000); // the close summed it
    expect(Date.parse(closed.close?.at ?? '')).toBeGreaterThanOrEqual(Date.parse(ahead));
    await confirmed(t.db, closed.id);
    const again = await t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Ya' });
    expect(again.close?.expected_cash).toBe(105000); // counted once, not twice
  });

  it('#1028: a payment hours ahead moves the close by the clock tolerance at most, and an unreadable stamp still closes', async () => {
    for (const stamp of ['hours', 'garbled']) {
      const t = await tablet(stepping());
      const orders = createOrderCommands(
        () => Promise.resolve(t.db),
        { staffId: BETO.id, deviceId: DEVICE, folioPrefix: 'A', permissions: BETO.permissions },
        stepping(),
      );
      await t.as(BETO).open(100000);
      const order = await orders.addDish(
        { orderId: null, tableId: id(401) },
        { menuItemId: PASTOR.id, qty: 2 },
      );
      const paid = await orders.pay(order.id, {
        checkId: order.checks[0]?.id ?? '',
        method: 'cash',
        amount: 5000,
        tip: 0,
        tendered: 5000,
      });
      const [first] = paid.payments ?? [];
      if (first === undefined) throw new Error('the order has no payment');
      const created_at =
        stamp === 'hours'
          ? new Date(Date.parse(first.created_at) + 5 * 3_600_000).toISOString()
          : 'not a time';
      await t.db.query(`UPDATE pos_order SET doc = ? WHERE id = ?`, [
        JSON.stringify({ ...paid, payments: [{ ...first, created_at }] }),
        paid.id,
      ]);
      const before = Date.parse(first.created_at);
      const closed = await t.as(BETO).close({ counted: COUNT, note: null });
      const at = Date.parse(closed.close?.at ?? '');
      expect(at).toBeLessThanOrEqual(before + 10_000 + 5 * 60_000); // the clock tolerance, no more
      expect(at).toBeGreaterThanOrEqual(before);
    }
  });

  it('the new count is the one that stands: a recount the server sent back is dropped from the tablet copy', async () => {
    const { db, as, closed } = await closedWith();
    const old = { ...(closed.close ?? failed()), at: '2026-12-13T19:30:00Z', counted_cash: 70000 };
    const pulled = {
      ...closed,
      recount: { device_id: DEVICE, received_at: '2026-12-13T19:31:00Z', close: old },
    } as Shift;
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [
      JSON.stringify(pulled),
      closed.id,
    ]);
    const again = await as(BETO).recount(closed.id, { counted: COUNT, reason: 'Una más' });
    expect(again.recount).toBeNull();
    expect(standingCount(again)).toBe(100000);
  });

  it('refuses when another person counted again already: the server would hold the shift', async () => {
    const { db, as, closed } = await closedWith();
    const byMaya = await as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Revisión' });
    await confirmed(db, closed.id);
    // Before the server's copy is back, the tablet's `close` is Maya's: the tablet no longer knows
    // Beto closed it, but a recount by another person stands, and that is what it says (#1019).
    await expect(
      as(BETO).recount(byMaya.id, { counted: COUNT, reason: 'Yo sé' }),
    ).rejects.toMatchObject({ code: 'recount_by_other' });
    // The server's copy came back with the recount apart: Beto closed it, Maya's recount stands.
    const pulled = {
      ...closed,
      recount: { device_id: DEVICE, received_at: byMaya.updated_at, close: byMaya.close },
    } as Shift;
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [
      JSON.stringify(pulled),
      closed.id,
    ]);
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Yo sé' }),
    ).rejects.toMatchObject({ code: 'recount_by_other' });
    // The person who made it may count again.
    await as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Otra vez' });
  });

  it('refuses a shift whose count a manager already fixed: the server would hold it again', async () => {
    const { db, as, closed } = await closedWith();
    const resolved = {
      ...closed,
      resolution: { counted_cash: 90000, opening_float: 100000 },
    } as Shift;
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [
      JSON.stringify(resolved),
      closed.id,
    ]);
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_resolved' });
  });

  it('says so when the server refused the close, instead of asking to wait', async () => {
    const { db, as, closed } = await closedWith();
    await db.query(
      `INSERT INTO shift_pending (shift_id, rev, queued_at, refused) VALUES (?, 1, 0, 'x')`,
      [closed.id],
    );
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_refused' });
  });

  // #1085: a refusal that tells the reader to ask a manager is wrong for the manager who got it.
  it('a manager refused after the closer recounted is told in the manager code', async () => {
    const { db, as, closed } = await closedWith();
    await as(BETO).recount(closed.id, { counted: COUNT, reason: 'Yo' });
    await confirmed(db, closed.id);
    await expect(
      as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Yo también' }),
    ).rejects.toMatchObject({ code: 'recount_by_other_manager' });
  });

  it('a manager is told in the manager code that a manager already fixed the count', async () => {
    const { db, as, closed } = await closedWith();
    const resolved = { ...closed, resolution: { counted_cash: 90000, opening_float: 100000 } };
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [
      JSON.stringify(resolved),
      closed.id,
    ]);
    await expect(
      as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_resolved_manager' });
  });

  it('a manager is told in the manager code that the shift is held', async () => {
    const { db, as, closed } = await closedWith();
    const held = { ...closed, flags: ['sync_conflict'] } as Shift;
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [JSON.stringify(held), closed.id]);
    await expect(
      as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Sí' }),
    ).rejects.toMatchObject({ code: 'shift_held_manager' });
  });

  // #1105: "ask a manager" is wrong for the manager too, for the two refusals of a close that
  // never reached the server.
  it('a manager whose close the server refused gets the manager code; the closer keeps the plain one', async () => {
    const { db, as, closed } = await closedWith();
    await db.query(
      `INSERT INTO shift_pending (shift_id, rev, queued_at, refused) VALUES (?, 1, 0, 'x')`,
      [closed.id],
    );
    await expect(
      as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_refused_manager' });
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_refused' });
  });

  it('a manager on a tablet not paired here gets the manager code; the closer keeps the plain one', async () => {
    const { db, as, closed } = await closedWith();
    await db.query(
      `INSERT INTO shift_pending (shift_id, rev, queued_at, misplaced) VALUES (?, 1, 0, 'wrong_device')`,
      [closed.id],
    );
    await expect(
      as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_misplaced_manager' });
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_misplaced' });
  });

  it('a recount at the same clock reading is still later than the close it follows', async () => {
    const t = await tablet(() => Date.parse('2026-12-13T18:00:00Z'));
    await t.as(BETO).open(100000);
    const closed = await t.as(BETO).close({ counted: COUNT, note: null });
    await confirmed(t.db, closed.id);
    const first = await t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra vez' });
    await confirmed(t.db, closed.id);
    const second = await t.as(BETO).recount(closed.id, { counted: COUNT, reason: 'Y otra' });
    const at = (s: Shift) => Date.parse(s.close?.at ?? '');
    expect(at(first)).toBeGreaterThan(at(closed));
    expect(at(second)).toBeGreaterThan(at(first));
  });

  it('a recount goes after the standing recount the server sent back, not only after the first close', async () => {
    const { db, as, closed } = await closedWith();
    const standing = {
      device_id: DEVICE,
      received_at: '2026-12-13T19:00:00Z',
      close: { ...(closed.close ?? failed()), at: '2026-12-13T19:30:00Z' },
    };
    const pulled = { ...closed, recount: standing } as Shift;
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [
      JSON.stringify(pulled),
      closed.id,
    ]);
    const again = await as(BETO).recount(closed.id, { counted: COUNT, reason: 'Una vez más' });
    expect(Date.parse(again.close?.at ?? '')).toBeGreaterThan(Date.parse('2026-12-13T19:30:00Z'));
  });

  it('a manager who may reopen recounts a shift another person closed', async () => {
    const { as, closed } = await closedWith();
    const again = await as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Revisión' });
    expect(again.close).toMatchObject({ by: MAYA.id, counted_cash: 100000 });
  });

  it('another cashier is refused: only the closer or a person who may reopen recounts', async () => {
    const { as, closed } = await closedWith();
    await expect(
      as(CARLA).recount(closed.id, { counted: COUNT, reason: 'Yo cuento' }),
    ).rejects.toMatchObject({ code: 'permission_missing' });
    await expect(
      as(ANA).recount(closed.id, { counted: COUNT, reason: 'Yo cuento' }),
    ).rejects.toMatchObject({ code: 'permission_missing' });
  });

  it('needs a reason and a count, and refuses a shift that is open, held or not on this tablet', async () => {
    const { db, as, closed } = await closedWith();
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: '  ' }),
    ).rejects.toMatchObject({
      code: 'reason_required',
    });
    await expect(as(BETO).recount(closed.id, { counted: [], reason: 'Sí' })).rejects.toMatchObject({
      code: 'count_required',
    });
    await expect(as(BETO).recount(id(999), { counted: COUNT, reason: 'Sí' })).rejects.toMatchObject(
      {
        code: 'not_found',
      },
    );
    const held = { ...closed, flags: ['sync_conflict'] } as Shift;
    await db.query(`UPDATE pos_shift SET doc = ? WHERE id = ?`, [JSON.stringify(held), closed.id]);
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Sí' }),
    ).rejects.toMatchObject({
      code: 'shift_held',
    });
    const open = await as(BETO).open(5000);
    await expect(as(BETO).recount(open.id, { counted: COUNT, reason: 'Sí' })).rejects.toMatchObject(
      {
        code: 'shift_not_closed',
      },
    );
    expect((await readCashDesk(db, DEVICE))?.shift.id).toBe(open.id); // still open, untouched
  });

  it('a person with no right to the shift gets "no permission" after a recount too, not "someone counted"', async () => {
    const { db, as, closed } = await closedWith();
    const byMaya = await as(MAYA).recount(closed.id, { counted: COUNT, reason: 'Revisión' });
    await confirmed(db, closed.id);
    // Ana has no `pos.shift`: she never could count it, whoever counted it since.
    await expect(
      as(ANA).recount(byMaya.id, { counted: COUNT, reason: 'Yo' }),
    ).rejects.toMatchObject({ code: 'permission_missing' });
  });

  it('says why a recount cannot go yet: sending, refused, or the tablet is not paired right (#1019)', async () => {
    const { db, as, closed } = await closedWith();
    expect(await readRecountBlock(db, closed.id)).toBeNull();
    await db.query(`INSERT INTO shift_pending (shift_id, rev, queued_at) VALUES (?, 1, 0)`, [
      closed.id,
    ]);
    expect(await readRecountBlock(db, closed.id)).toBe('shift_unsent');
    await db.query(`UPDATE shift_pending SET misplaced = 'wrong_device' WHERE shift_id = ?`, [
      closed.id,
    ]);
    expect(await readRecountBlock(db, closed.id)).toBe('shift_misplaced');
    await expect(
      as(BETO).recount(closed.id, { counted: COUNT, reason: 'Otra vez' }),
    ).rejects.toMatchObject({ code: 'shift_misplaced' });
    await db.query(`UPDATE shift_pending SET refused = 'invalid: x'`);
    expect(await readRecountBlock(db, closed.id)).toBe('shift_refused');
  });

  it('finds the last shift this tablet closed, and who may count it again', async () => {
    const { db, closed } = await closedWith();
    expect((await readLastClosedShift(db, DEVICE))?.id).toBe(closed.id);
    expect(await readLastClosedShift(db, id(901))).toBeNull();
    expect(mayRecount(closed, BETO.id, BETO.permissions)).toBe(true);
    expect(mayRecount(closed, MAYA.id, MAYA.permissions)).toBe(true);
    expect(mayRecount(closed, CARLA.id, CARLA.permissions)).toBe(false);
    expect(mayRecount(closed, ANA.id, ANA.permissions)).toBe(false);
  });
});
