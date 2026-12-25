import {
  type CashMovement,
  centavos,
  type PosStaff,
  type PushResult,
  type Shift,
} from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { LocalDb } from '../db/types';
import type { PinKeys } from '../pin/pinCrypto';
import { applyPull, applySnapshot } from './apply';
import { nextCashBatch, settleCash } from './cashOutbox';
import { ANA, id, LOCATION_ID, PASTOR, pullOf, shiftOf, snapshotOf, T0 } from './fixtures.testing';
import { readLeftHandIns } from './leftHandIns';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1505: a receipt or a write-off of a closed corte's cash that the server refused (`invalid`,
 * `out_of_range`: it stored nothing) stays on the tablet, marked `cash_pending.refused`, and
 * settles nothing there either: Caja's "De un corte cerrado", her Mi turno and the prune of the
 * closed shift read the cash as still owed, as the server does.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const GERENTE: PosStaff = {
  ...ANA,
  id: id(302),
  display_name: 'Gerente',
  role: 'manager',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement', 'pos.reopen', 'pos.void'],
};
const DEVICE = id(900);
const COUNT = [{ denomination: centavos(50000), count: 1 }];
const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

/** Ana took 35.00 at her table; the manager closed leaving it; Beto opened the next shift. */
async function leftWithAna() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO, GERENTE], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const as = (who: PosStaff) =>
    createShiftCommands(() => Promise.resolve(db), { staffId: who.id, deviceId: DEVICE }, tick);
  await as(BETO).open(50000);
  const waiter = createOrderCommands(
    () => Promise.resolve(db),
    {
      staffId: ANA.id,
      deviceId: id(901),
      folioPrefix: 'B',
      permissions: ['pos.sell', 'pos.pay'],
      collectsAtTable: true,
    },
    tick,
  );
  /** Ana takes 35.00 in cash at a table of her own (`table`). */
  const atTable = async (table: number) => {
    const order = await waiter.addDish(
      { orderId: null, tableId: id(table) },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    await waiter.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 3000,
      tip: 500,
      tendered: 3500,
    });
  };
  await atTable(401);
  const closed = await as(GERENTE).close({ counted: COUNT, note: null });
  await as(BETO).open(20000);
  return { db, as, closed, atTable, now: () => clock };
}

/** The cash push carries what waits; the server refuses `movementId` with `code`. */
async function serverRefuses(
  db: LocalDb,
  now: number,
  movementId: string,
  code: 'invalid' | 'out_of_range',
) {
  const batch = await nextCashBatch(db, LOCATION_ID, now);
  if (batch === null) throw new Error('nothing waits to be pushed');
  expect(batch.movements.map((m) => m.id)).toContain(movementId);
  const report = await settleCash(
    db,
    batch,
    batch.movements.map((m): PushResult =>
      m.id === movementId
        ? { entity: 'cash_movement', id: m.id, outcome: 'rejected', code }
        : { entity: 'cash_movement', id: m.id, outcome: 'applied' },
    ),
  );
  expect(report.refused).toBeGreaterThanOrEqual(1);
}

async function stillOwed(db: LocalDb, closed: Shift) {
  // the closed corte on this tablet (its screen and printout) as the server's
  expect((await readShiftReport(db, closed.id))?.report.hand_ins).toMatchObject([
    { staff_id: ANA.id, pending: 3500, received_after_close: 0, written_off: 0 },
  ]);
  const desk = await readCashDesk(db, DEVICE);
  expect(desk?.leftHandIns).toMatchObject([{ staffId: ANA.id, pending: 3500 }]);
  expect((await readLeftHandIns(db, LOCATION_ID)).rows).toMatchObject([
    { staffId: ANA.id, pending: 3500 },
  ]);
  expect(await readMyShift(db, ANA.id)).toMatchObject({
    toHandInClosed: 3500,
    writtenOffClosed: 0,
  });
}

describe('a refused receipt or write-off of a closed corte’s cash settles nothing (#1505)', () => {
  it('a receipt the server refused: the cash is owed again in Caja and in Mi turno', async () => {
    const { db, as, closed, now } = await leftWithAna();
    const [receipt] = await as(BETO).receiveLeftHandIn(ANA.id, {
      staffId: GERENTE.id,
      keys: keysOf(),
    });
    if (receipt === undefined) throw new Error('no receipt');
    expect((await readCashDesk(db, DEVICE))?.leftHandIns).toEqual([]);
    expect((await readShiftReport(db, closed.id))?.report.hand_ins).toMatchObject([
      { staff_id: ANA.id, pending: 0, received_after_close: 3500 },
    ]);
    await serverRefuses(db, now(), receipt.id, 'invalid');
    await stillOwed(db, closed);
  });

  it('a write-off the server refused: the cash is owed again, never shown written off', async () => {
    const { db, as, closed, now } = await leftWithAna();
    const [off] = await as(GERENTE).writeOffLeftHandIn(ANA.id, 'write_off_left');
    if (off === undefined) throw new Error('no write-off');
    expect((await readMyShift(db, ANA.id)).writtenOffClosed).toBe(3500);
    await serverRefuses(db, now(), off.id, 'out_of_range');
    await stillOwed(db, closed);
  });

  it('a receipt of the open shift the server refused: Mi turno says she still holds it', async () => {
    const { db, as, atTable, now } = await leftWithAna();
    await atTable(401); // the first order there is paid: the table is free again
    expect((await readMyShift(db, ANA.id)).toHandIn).toBe(7000);
    const receipt = await as(BETO).receiveHandIn(ANA.id);
    expect((await readMyShift(db, ANA.id)).toHandIn).toBe(3500);
    await serverRefuses(db, now(), receipt.id, 'invalid');
    expect(await readMyShift(db, ANA.id)).toMatchObject({ toHandIn: 7000, toHandInClosed: 3500 });
  });

  it('#1513: Caja says so too, leaves it out of the drawer and receives it again', async () => {
    const { db, as, atTable, now } = await leftWithAna();
    await atTable(401);
    const before = await readCashDesk(db, DEVICE);
    expect(before?.handIns).toMatchObject([{ staffId: ANA.id, pending: 3500 }]);
    const receipt = await as(BETO).receiveHandIn(ANA.id);
    expect((await readCashDesk(db, DEVICE))?.expected).toBe((before?.expected ?? 0) + 3500);
    await serverRefuses(db, now(), receipt.id, 'invalid');
    const refused = await readCashDesk(db, DEVICE);
    // still listed, marked as the server's refusal, and counted nowhere
    expect(refused?.handIns).toMatchObject([{ staffId: ANA.id, pending: 3500 }]);
    expect(refused?.expected).toBe(before?.expected);
    expect(refused?.movements.map((m) => m.id)).toContain(receipt.id);
    expect([...(refused?.refused ?? [])]).toEqual([receipt.id]);
    // a cashier closes only after receiving it; receiving it again works
    await expect(as(BETO).close({ counted: COUNT, note: null })).rejects.toMatchObject({
      code: 'hand_ins_pending',
    });
    const again = await as(BETO).receiveHandIn(ANA.id);
    expect(again.id).not.toBe(receipt.id);
    const after = await readCashDesk(db, DEVICE);
    expect(after?.handIns).toEqual([]);
    expect(after?.expected).toBe((before?.expected ?? 0) + 3500);
    expect(await readMyShift(db, ANA.id)).toMatchObject({ toHandIn: 3500, toHandInClosed: 3500 });
  });

  it('#1513: a manager’s close leaves it out of the drawer and names it as still owed', async () => {
    const { db, as, atTable, now } = await leftWithAna();
    await atTable(401);
    const before = (await readCashDesk(db, DEVICE))?.expected;
    const receipt = await as(BETO).receiveHandIn(ANA.id);
    await serverRefuses(db, now(), receipt.id, 'invalid');
    const closed = await as(GERENTE).close({ counted: COUNT, note: null });
    expect(closed.close?.expected_cash).toBe(before);
    // #1521: with what other open shifts' drawers had received of her cash, as known (nothing)
    expect(closed.close?.hand_ins_left).toEqual([
      { staff_id: ANA.id, amount: 3500, received_elsewhere: 0 },
    ]);
  });

  it('#1513: a refused correction moves nothing; a refused movement has none', async () => {
    const { db, as, now } = await leftWithAna();
    const base = (await readCashDesk(db, DEVICE))?.expected ?? 0;
    const out = await as(BETO).record({ kind: 'cash_out', amount: 10000, reasonCode: 'supplies' });
    const fix = await as(BETO).correct(out.id, { rightAmount: 5000, reasonCode: 'typo' });
    expect((await readCashDesk(db, DEVICE))?.expected).toBe(base - 5000);
    await serverRefuses(db, now(), fix.id, 'invalid');
    expect((await readCashDesk(db, DEVICE))?.expected).toBe(base - 10000);
    // the next correction starts from what the server holds: the 100.00 out, uncorrected
    const again = await as(BETO).correct(out.id, { rightAmount: 6000, reasonCode: 'typo' });
    expect(again.amount).toBe(4000);
    expect((await readCashDesk(db, DEVICE))?.expected).toBe(base - 6000);
    const stray = await as(BETO).record({
      kind: 'cash_in',
      amount: 2000,
      reasonCode: 'change_fund',
    });
    await serverRefuses(db, now(), stray.id, 'out_of_range');
    await expect(
      as(BETO).correct(stray.id, { rightAmount: 0, reasonCode: 'typo' }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('a closed shift whose receipt or write-off was refused stays on the device (#1505)', () => {
  const DAY = 24 * 3600 * 1000;
  const ago = (days: number) => new Date(Date.parse(T0) - days * DAY).toISOString();
  const OLD: Shift = shiftOf(710, {
    status: 'closed',
    device_id: id(950),
    business_date: ago(30).slice(0, 10),
    opened_at: ago(30),
    updated_at: ago(30),
    close: {
      at: ago(30),
      by: id(302),
      counted: [],
      counted_cash: centavos(1000),
      expected_cash: centavos(1000),
      difference: centavos(0),
      hand_ins_left: [{ staff_id: ANA.id, amount: centavos(3500) }],
    },
  });
  const OPEN = shiftOf(701);
  const move = (n: number, kind: 'cash_in' | 'write_off'): CashMovement => ({
    id: id(n),
    shift_id: OPEN.id,
    kind,
    amount: centavos(3500),
    reason_code: kind === 'write_off' ? 'write_off_left' : 'waiter_hand_in',
    from_staff_id: ANA.id,
    from_shift_id: OLD.id,
    created_at: T0,
    created_by: id(302),
    device_id: OPEN.device_id,
    flags: [],
  });

  it('the prune keeps it while all that settled it was refused', async () => {
    for (const kind of ['cash_in', 'write_off'] as const) {
      const db = openTestDb();
      await migrate(db);
      await applySnapshot(
        db,
        snapshotOf({ staff: [ANA], open_orders: [], open_shifts: [OPEN], left_shifts: [OLD] }),
      );
      const m = move(810, kind);
      await db.batch([
        {
          sql: `INSERT INTO pos_cash_movement (id, shift_id, doc) VALUES (?, ?, ?)`,
          params: [m.id, m.shift_id, JSON.stringify(m)],
        },
        {
          sql: `INSERT INTO cash_pending (movement_id, queued_at, refused) VALUES (?, ?, ?)`,
          params: [m.id, Date.parse(T0), 'invalid: refused'],
        },
      ]);
      await applyPull(db, pullOf('11'));
      const held = await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id]);
      expect(held, kind).toHaveLength(1);
      expect(await readMyShift(db, ANA.id)).toMatchObject({
        toHandInClosed: 3500,
        writtenOffClosed: 0,
      });
    }
  });
});
