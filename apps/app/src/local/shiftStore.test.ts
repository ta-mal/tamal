import { centavos, type PosStaff } from '@tamal/api-client';
import { MoneyError } from '@tamal/money';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applyPull, applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, pullOf, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { createShiftCommands, readCashDesk } from './shiftStore';

const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const DEVICE = id(900);
const TABLE_ID = id(401);

async function desk(who: PosStaff = BETO, deviceId = DEVICE) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const who3 = {
    staffId: who.id,
    deviceId,
    folioPrefix: 'A',
    permissions: who.permissions,
  };
  const shifts = createShiftCommands(() => Promise.resolve(db), who3, tick);
  const orders = createOrderCommands(() => Promise.resolve(db), who3, tick);
  return { db, shifts, orders };
}

const pending = async (db: Awaited<ReturnType<typeof desk>>['db'], table: string) =>
  Number((await db.query(`SELECT COUNT(*) AS n FROM ${table}`))[0]?.n);

describe('the cash desk on the tablet', () => {
  it('opens a shift with a float, saved and queued to push in one step', async () => {
    const { db, shifts } = await desk();
    const opened = await shifts.open(150000);
    expect(opened).toMatchObject({ status: 'open', opening_float: 150000, device_id: DEVICE });
    const state = await readCashDesk(db, DEVICE);
    expect(state?.shift.id).toBe(opened.id);
    expect(state?.expected).toBe(150000);
    expect(await pending(db, 'shift_pending')).toBe(1);
  });

  it('refuses a second open shift on the same tablet, and a person without the permission', async () => {
    const { shifts } = await desk();
    await shifts.open(0);
    await expect(shifts.open(0)).rejects.toMatchObject({ code: 'shift_already_open' });
    const waiter = await desk(ANA);
    await expect(waiter.shifts.open(0)).rejects.toMatchObject({ code: 'permission_missing' });
  });

  it('two tablets have two separate shifts', async () => {
    const one = await desk(BETO, id(900));
    const two = await desk(BETO, id(901));
    const a = await one.shifts.open(1000);
    const b = await two.shifts.open(2000);
    expect(a.id).not.toBe(b.id);
    expect((await readCashDesk(one.db, id(900)))?.shift.opening_float).toBe(1000);
  });

  it('records cash in and out with a reason and moves the expected cash', async () => {
    const { db, shifts } = await desk();
    await shifts.open(100000);
    await shifts.record({ kind: 'cash_out', amount: 7550, reasonCode: 'supplies', note: 'hielo' });
    await shifts.record({ kind: 'cash_in', amount: 20000, reasonCode: 'change_fund' });
    const state = await readCashDesk(db, DEVICE);
    expect(state?.movements).toHaveLength(2);
    expect(state?.expected).toBe(100000 - 7550 + 20000);
    expect(await pending(db, 'cash_pending')).toBe(2);
  });

  it('refuses a movement with no open shift', async () => {
    const { shifts } = await desk();
    await expect(
      shifts.record({ kind: 'cash_in', amount: 100, reasonCode: 'change_fund' }),
    ).rejects.toMatchObject({ code: 'no_open_shift' });
  });

  it('fixes a withdrawal typed with an extra zero by a correction that stays on the list', async () => {
    const { db, shifts } = await desk();
    await shifts.open(500000);
    const wrong = await shifts.record({
      kind: 'withdrawal',
      amount: 100000,
      reasonCode: 'bank_deposit',
    });
    await shifts.correct(wrong.id, { rightAmount: 10000, reasonCode: 'typo' });
    const state = await readCashDesk(db, DEVICE);
    expect(state?.movements.map((m) => m.kind)).toEqual(['withdrawal', 'correction']);
    expect(state?.expected).toBe(500000 - 10000);
  });

  it('counts the cash of this shift only: a cash sale with tip is in, a card sale is not', async () => {
    const { db, shifts, orders } = await desk();
    const opened = await shifts.open(100000);
    const order = await orders.addDish(
      { orderId: null, tableId: TABLE_ID },
      { menuItemId: PASTOR.id, qty: 2 },
    );
    const check = order.checks[0]?.id ?? '';
    await orders.pay(order.id, {
      checkId: check,
      method: 'cash',
      amount: 3000,
      tip: 500,
      tendered: 5000,
    });
    const state = await readCashDesk(db, DEVICE);
    expect(state?.shift.id).toBe(opened.id);
    expect(state?.expected).toBe(100000 + 3000 + 500);
  });

  describe('a waiter’s cash at the table (#1449, entrega-caja)', () => {
    /** Ana charges cash on her own phone; the cashier's tablet holds the shift. */
    async function anaCharges(open = true) {
      const rig = await desk();
      if (open) await rig.shifts.open(50000);
      let clock = Date.parse('2026-12-13T18:30:00Z');
      const waiter = createOrderCommands(
        () => Promise.resolve(rig.db),
        {
          staffId: ANA.id,
          deviceId: id(901),
          folioPrefix: 'B',
          permissions: ['pos.sell', 'pos.pay'],
          collectsAtTable: true,
        },
        () => (clock += 1000),
      );
      const order = await waiter.addDish(
        { orderId: null, tableId: TABLE_ID },
        { menuItemId: PASTOR.id, qty: 2 },
      );
      const check = order.checks[0]?.id ?? '';
      const charge = () =>
        waiter.pay(order.id, {
          checkId: check,
          method: 'cash',
          amount: 3000,
          tip: 500,
          tendered: 3500,
        });
      return { ...rig, charge };
    }

    it('is marked at the table, is not in the drawer and is no shortage', async () => {
      const { db, charge } = await anaCharges();
      const paid = await charge();
      expect(paid.payments?.at(-1)).toMatchObject({ method: 'cash', at_table: true });
      const state = await readCashDesk(db, DEVICE);
      expect(state?.expected).toBe(50000); // the float only: the cash is Ana's
      // #1576 (propina-tuya): her 5.00 cash tip is hers; she hands in the 30.00 sale
      expect(state?.handIns).toMatchObject([{ staffId: ANA.id, name: 'Ana', pending: 3000 }]);
    });

    it('Recibir moves it into the drawer count once, naming her', async () => {
      const { db, shifts, charge } = await anaCharges();
      await charge();
      const got = await shifts.receiveHandIn(ANA.id);
      expect(got).toMatchObject({
        kind: 'cash_in',
        amount: 3000,
        from_staff_id: ANA.id,
        reason_code: 'waiter_hand_in',
      });
      const state = await readCashDesk(db, DEVICE);
      expect(state?.expected).toBe(53000);
      expect(state?.handIns).toEqual([]);
      await expect(shifts.receiveHandIn(ANA.id)).rejects.toMatchObject({
        code: 'nothing_to_receive',
      });
      expect(await pending(db, 'cash_pending')).toBe(1);
    });

    it('a waiter cannot charge when no cashier shift is open, and is told what to do', async () => {
      const { charge } = await anaCharges(false);
      await expect(charge()).rejects.toMatchObject({ code: 'no_open_shift_waiter' });
    });

    it('cash a waiter did not take at the table stays plain drawer cash', async () => {
      const rig = await desk(); // the cashier's own commands carry no mark
      await rig.shifts.open(10000);
      const order = await rig.orders.addDish(
        { orderId: null, tableId: TABLE_ID },
        { menuItemId: PASTOR.id, qty: 2 },
      );
      const paid = await rig.orders.pay(order.id, {
        checkId: order.checks[0]?.id ?? '',
        method: 'cash',
        amount: 3000,
        tip: 0,
        tendered: 3000,
      });
      expect(paid.payments?.at(-1)?.at_table).toBeUndefined();
      expect((await readCashDesk(rig.db, DEVICE))?.expected).toBe(13000);
    });
  });

  it('closes blind: the count is saved with the expected and the difference, and the shift is closed', async () => {
    const { db, shifts } = await desk();
    await shifts.open(100000);
    await shifts.record({ kind: 'cash_out', amount: 10000, reasonCode: 'supplies' });
    const closed = await shifts.close({
      counted: [
        { denomination: centavos(50000), count: 1 },
        { denomination: centavos(20000), count: 2 },
      ],
      note: null,
    });
    expect(closed.close).toMatchObject({
      counted_cash: 90000,
      expected_cash: 90000,
      difference: 0,
    });
    expect(await readCashDesk(db, DEVICE)).toBeNull();
    expect(await pending(db, 'shift_pending')).toBe(1);
    const [row] = await db.query(`SELECT rev FROM shift_pending`);
    expect(Number(row?.rev)).toBe(2); // opened, then closed: the push carries the close
  });

  it('a drawer sum past the money cap still reads: no expected number, the movements stay, and the close refuses (#994)', async () => {
    const { db, shifts } = await desk();
    await shifts.open(Number.MAX_SAFE_INTEGER);
    await shifts.record({ kind: 'cash_in', amount: 1, reasonCode: 'change_fund' });
    const state = await readCashDesk(db, DEVICE); // used to throw a MoneyError: Caja stayed blank
    expect(state?.expected).toBeNull();
    expect(state?.movements).toHaveLength(1);
    await expect(
      shifts.close({ counted: [{ denomination: centavos(50000), count: 1 }], note: null }),
    ).rejects.toBeInstanceOf(MoneyError);
    expect((await readCashDesk(db, DEVICE))?.shift.status).toBe('open'); // nothing was saved
  });

  it('a pull that still has the shift open does not undo a close the server has not confirmed', async () => {
    const { db, shifts } = await desk();
    const opened = await shifts.open(100000);
    await shifts.close({ counted: [{ denomination: centavos(50000), count: 2 }], note: null });
    await applyPull(db, pullOf('11', { shifts: [opened] }));
    expect(await readCashDesk(db, DEVICE)).toBeNull();
    const [row] = await db.query(`SELECT status FROM pos_shift WHERE id = ?`, [opened.id]);
    expect(row?.status).toBe('closed');
    expect(LOCATION_ID).toBeTruthy();
    expect(T0).toBeTruthy();
  });
});
