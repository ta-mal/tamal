import { type CashMovement, centavos, type PosStaff, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PinKeys } from '../pin/pinCrypto';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, PASTOR, pullOf, shiftOf, snapshotOf, T0 } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { correctMovement } from './shiftDocs';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1502 (proposed, recommended default "dar-por-perdido"): a manager writes off the cash a closed
 * corte left with a waiter that nobody will hand over. It is its own fact (a `write_off` naming
 * her and the closed shift, with its reason and who allowed it), in no drawer; Caja stops listing
 * it, the closed corte shows it as written off and her Mi turno says so, never as owed; a closed
 * shift all written off goes from the device like one all received.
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
  const order = await waiter.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: 3000,
    tip: 500,
    tendered: 3500,
  });
  const closed = await as(GERENTE).close({ counted: COUNT, note: null });
  await as(BETO).open(20000);
  return { db, as, closed };
}

describe('a manager writes off a closed corte’s cash nobody will hand over (#1502)', () => {
  it('needs a person who may reopen, and a reason', async () => {
    const { db, as } = await leftWithAna();
    await expect(as(BETO).writeOffLeftHandIn(ANA.id, 'write_off_left')).rejects.toMatchObject({
      code: 'permission_missing',
    });
    await expect(
      as(GERENTE).writeOffLeftHandIn(ANA.id, 'none' as 'write_off_left'),
    ).rejects.toMatchObject({ code: 'reason_required' });
    // never through the plain movement command, which only asks pos.cash_movement
    await expect(
      as(BETO).record({
        kind: 'write_off',
        amount: 3500,
        reasonCode: 'write_off_left',
        fromStaffId: ANA.id,
        fromShiftId: (await readCashDesk(db, DEVICE))?.leftHandIns[0]?.shiftIds[0] ?? '',
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    expect((await readCashDesk(db, DEVICE))?.leftHandIns).toHaveLength(1);
  });

  it('is its own fact, in no drawer: Caja, the corte and Mi turno show it written off', async () => {
    const { db, as, closed } = await leftWithAna();
    const [off, ...more] = await as(BETO).writeOffLeftHandIn(ANA.id, 'write_off_mistake', {
      staffId: GERENTE.id,
      keys: keysOf(),
    });
    expect(more).toEqual([]);
    expect(off).toMatchObject({
      kind: 'write_off',
      amount: 3000, // #1576: her 5.00 cash tip is hers, never left with her
      reason_code: 'write_off_mistake',
      from_staff_id: ANA.id,
      from_shift_id: closed.id,
      created_by: BETO.id,
      authorized_by: GERENTE.id,
    });
    expect(off?.authorization_proof).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.leftHandIns).toEqual([]);
    // the open drawer expects its float alone: the write-off moved no cash
    expect(desk?.expected).toBe(20000);
    expect(desk?.movements.map((m) => m.kind)).toEqual(['write_off']);
    const corte = await readShiftReport(db, closed.id);
    expect(corte?.report.hand_ins).toMatchObject([
      { staff_id: ANA.id, pending: 0, received_after_close: 0, written_off: 3000 },
    ]);
    expect(await readMyShift(db, ANA.id)).toMatchObject({
      toHandIn: 0,
      toHandInClosed: 0,
      writtenOffClosed: 3000,
    });
    // nothing is left to write off or to receive, and a write-off is never corrected
    await expect(as(GERENTE).writeOffLeftHandIn(ANA.id, 'write_off_left')).rejects.toMatchObject({
      code: 'nothing_to_receive',
    });
    if (off === undefined) throw new Error('no write-off');
    expect(() =>
      correctMovement(
        off,
        [],
        { rightAmount: 0, reasonCode: 'counted_wrong' },
        {
          by: GERENTE.id,
          deviceId: DEVICE,
          now: Date.parse('2026-12-13T19:00:00Z'),
        },
      ),
    ).toThrow(/never corrected/);
  });

  it('a manager at the register writes off what the receipts left', async () => {
    const { db, as, closed } = await leftWithAna();
    const [off] = await as(GERENTE).writeOffLeftHandIn(ANA.id, 'write_off_left');
    expect(off).toMatchObject({ from_shift_id: closed.id, created_by: GERENTE.id });
    expect(off?.authorized_by).toBeUndefined();
    expect((await readCashDesk(db, DEVICE))?.leftHandIns).toEqual([]);
  });
});

describe('a closed shift all written off goes from the device (#1502)', () => {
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
  const move = (n: number, kind: 'cash_in' | 'write_off', amount: number): CashMovement => ({
    id: id(n),
    shift_id: OPEN.id,
    kind,
    amount: centavos(amount),
    reason_code: kind === 'write_off' ? 'write_off_left' : 'waiter_hand_in',
    from_staff_id: ANA.id,
    from_shift_id: OLD.id,
    created_at: T0,
    created_by: id(302),
    device_id: OPEN.device_id,
    flags: [],
  });
  const deviceWith = async (cash: CashMovement[]) => {
    const db = openTestDb();
    await migrate(db);
    await applySnapshot(
      db,
      snapshotOf({
        staff: [ANA],
        open_orders: [],
        open_shifts: [OPEN],
        left_shifts: [OLD],
        cash_movements: cash,
      }),
    );
    await applyPull(db, pullOf('11'));
    return db;
  };
  const held = async (db: Awaited<ReturnType<typeof deviceWith>>) =>
    (await db.query(`SELECT id FROM pos_shift WHERE id = ?`, [OLD.id])).length;

  it('received in part and written off for the rest, it goes; written off in part, it stays', async () => {
    const done = await deviceWith([move(810, 'cash_in', 1000), move(811, 'write_off', 2500)]);
    expect(await held(done)).toBe(0);
    const part = await deviceWith([move(810, 'write_off', 2000)]);
    expect(await held(part)).toBe(1);
    expect(await readMyShift(part, ANA.id)).toMatchObject({
      toHandInClosed: 1500,
      writtenOffClosed: 2000,
    });
  });

  it('one the server held as not a manager’s writes off nothing: the shift stays owed', async () => {
    for (const flag of ['permission_missing', 'identity_unverified', 'unknown_staff'] as const) {
      const held_ = { ...move(812, 'write_off', 3500), flags: [flag] };
      const db = await deviceWith([held_]);
      expect(await held(db)).toBe(1);
      expect(await readMyShift(db, ANA.id)).toMatchObject({
        toHandInClosed: 3500,
        writtenOffClosed: 0,
      });
    }
  });
});
