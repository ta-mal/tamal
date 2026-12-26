import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { readMyShift } from './myShift';
import { createOrderCommands } from './orderStore';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1511 (proposed, recommended default "cualquier-turno"): a waiter's tablet charges into the
 * shift it has on hand, which can be an older open shift (another register's drawer, one nobody
 * closed). The newest drawer sees that cash and one "Recibir" takes it: the cash lands in the
 * receiving drawer, the sale stays the older shift's, and her Mi turno names the shift first.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const CARLA: PosStaff = { ...BETO, id: id(303), display_name: 'Carla' };
const OLD_REGISTER = id(899);
const DEVICE = id(900);
const COUNT = [{ denomination: centavos(50000), count: 1 }];

/** Beto's register opened first; Ana charged 35.00 into it; then Carla opened the newest drawer. */
async function chargedIntoTheOlderShift() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO, CARLA], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const at = (who: PosStaff, device: string) =>
    createShiftCommands(() => Promise.resolve(db), { staffId: who.id, deviceId: device }, tick);
  const old = await at(BETO, OLD_REGISTER).open(50000);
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
  const paid = await waiter.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: 3000,
    tip: 500,
    tendered: 3500,
  });
  const fresh = await at(CARLA, DEVICE).open(20000);
  return { db, at, old, fresh, paid };
}

describe('a waiter’s cash charged into an older open shift (#1511)', () => {
  it('shows in the newest drawer, named by the shift it was charged in, never in its count', async () => {
    const { db, old } = await chargedIntoTheOlderShift();
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.handIns).toEqual([]);
    expect(desk?.otherHandIns).toMatchObject([
      // #1576: her 5.00 cash tip is hers: the 30.00 sale is her hand-in
      { shiftId: old.id, openedBy: BETO.id, hand: { staffId: ANA.id, pending: 3000 } },
    ]);
    expect(desk?.expected).toBe(20000);
    // her Mi turno names the shift her cash counts in
    const mine = await readMyShift(db, ANA.id, Date.parse('2026-12-13T18:30:00Z'));
    expect(mine.toHandIn).toBe(3000);
    expect(mine.toHandInShifts).toEqual([{ shiftId: old.id, cashier: 'Beto', amount: 3000 }]);
  });

  it('one "Recibir" takes it into the newest drawer; the older shift keeps the sale, owes nothing', async () => {
    const { db, at, old, fresh, paid } = await chargedIntoTheOlderShift();
    const receipt = await at(CARLA, DEVICE).receiveHandIn(ANA.id);
    expect(receipt).toMatchObject({
      shift_id: fresh.id,
      kind: 'cash_in',
      amount: 3000,
      from_staff_id: ANA.id,
      from_shift_id: old.id,
      covers_payment_ids: [paid.payments?.[0]?.id],
    });
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.otherHandIns).toEqual([]);
    expect(desk?.expected).toBe(23000);
    const older = await readCashDesk(db, OLD_REGISTER);
    expect(older?.handIns).toEqual([]);
    expect(older?.expected).toBe(50000);
    expect((await readMyShift(db, ANA.id, Date.parse('2026-12-13T18:30:00Z'))).toHandIn).toBe(0);
    // a second tap has nothing to receive
    await expect(at(CARLA, DEVICE).receiveHandIn(ANA.id)).rejects.toMatchObject({
      code: 'nothing_to_receive',
    });
    // the older shift closes without a manager: nothing of hers is left there; its corte keeps
    // the sale and lists nothing pending
    const closed = await at(BETO, OLD_REGISTER).close({ counted: COUNT, note: null });
    expect(closed.close?.hand_ins_left ?? []).toEqual([]);
    const report = await readShiftReport(db, closed.id);
    expect((report?.report.hand_ins ?? []).map((h) => [h.amount + h.tips, h.pending])).toEqual([
      [3500, 0],
    ]);
  });

  it('a receipt corrected down leaves the rest hers in the older shift; its cashier receives it', async () => {
    const { db, at } = await chargedIntoTheOlderShift();
    const receipt = await at(CARLA, DEVICE).receiveHandIn(ANA.id);
    await at(CARLA, DEVICE).correct(receipt.id, { rightAmount: 2500, reasonCode: 'typo' });
    expect((await readCashDesk(db, DEVICE))?.expected).toBe(22500);
    const older = await readCashDesk(db, OLD_REGISTER);
    expect(older?.handIns).toMatchObject([{ staffId: ANA.id, pending: 500 }]);
    expect(older?.expected).toBe(50000);
    await at(BETO, OLD_REGISTER).receiveHandIn(ANA.id);
    const after = await readCashDesk(db, OLD_REGISTER);
    expect(after?.handIns).toEqual([]);
    // the 5.00 she still owed is in the older drawer now (`sumOf` reads Carla's receipt too)
    expect(after?.expected).toBe(50500);
  });
});
