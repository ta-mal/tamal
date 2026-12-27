import { centavos, type PosStaff } from '@tamal/api-client';
import { SAFE_DROP_REASON } from '@tamal/tickets';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, snapshotOf } from './fixtures.testing';
import { dropChoices } from './safeDrop';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1656 (proposed, "retiro-fuerte"): a drop to the safe on the tablet. Caja's "Efectivo en caja
 * ahora" is the desk's `expected`, the very sum the close saves as "Debía haber", so a drop
 * lowers both by its amount and the two always agree. A drop of more than the drawer holds is
 * saved, never refused, and the corte says by how much.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const DEVICE = id(900);

async function desk(who: PosStaff = BETO) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const me = { staffId: who.id, deviceId: DEVICE, folioPrefix: 'A', permissions: who.permissions };
  return { db, shifts: createShiftCommands(() => Promise.resolve(db), me, tick) };
}

const drop = (amount: number) => ({
  kind: 'withdrawal' as const,
  amount,
  reasonCode: SAFE_DROP_REASON,
});

describe('a drop to the safe on the tablet (#1656)', () => {
  it('lowers the cash in the drawer now and the close’s Debía haber by the same amount', async () => {
    const { db, shifts } = await desk();
    const shift = await shifts.open(150000);
    await shifts.record({ kind: 'cash_out', amount: 20000, reasonCode: 'bank_deposit' });
    const before = (await readCashDesk(db, DEVICE))?.expected;
    expect(before).toBe(130000);
    await shifts.record(drop(50000));
    const now = (await readCashDesk(db, DEVICE))?.expected;
    expect(now).toBe(80000);
    // the corte while open reads the same number, and sums the drop apart from the deposit
    const open = (await readShiftReport(db, shift.id))?.report;
    expect(open).toMatchObject({ expected_cash: 80000, safe_drops: 50000, safe_drops_over: 0 });
    const closed = await shifts.close({
      counted: [{ denomination: centavos(50000), count: 1 }],
      note: null,
    });
    expect(closed.close).toMatchObject({ expected_cash: now, counted_cash: 50000 });
    const corte = (await readShiftReport(db, shift.id))?.report;
    expect(corte).toMatchObject({ expected_cash: 80000, safe_drops: 50000, difference: -30000 });
  });

  it('saves a drop of more than the drawer holds, and the corte flags it', async () => {
    const { db, shifts } = await desk();
    const shift = await shifts.open(50000);
    const saved = await shifts.record(drop(80000));
    expect(saved).toMatchObject({ kind: 'withdrawal', reason_code: SAFE_DROP_REASON });
    expect((await readCashDesk(db, DEVICE))?.expected).toBe(-30000);
    const corte = (await readShiftReport(db, shift.id))?.report;
    expect(corte).toMatchObject({ safe_drops: 80000, safe_drops_over: 30000 });
  });

  it('asks a person without the cash permission for a manager', async () => {
    const { shifts } = await desk(BETO);
    await shifts.open(50000);
    const waiter = await desk(ANA);
    await expect(waiter.shifts.record(drop(10000))).rejects.toMatchObject({
      code: 'permission_missing',
    });
  });
});

describe('the amounts Caja offers for a drop (#1656)', () => {
  it('offers $500, $1,000, $2,000 and all but the float', () => {
    // 3,250.00 in the drawer, a float of 500.00: all but the float is 2,750.00
    expect(dropChoices(centavos(325000), centavos(50000))).toEqual([
      { amount: 50000, rest: false },
      { amount: 100000, rest: false },
      { amount: 200000, rest: false },
      { amount: 275000, rest: true },
    ]);
  });

  it('leaves out all but the float when the drawer holds no more than the float', () => {
    expect(dropChoices(centavos(50000), centavos(50000)).map((c) => c.rest)).toEqual([
      false,
      false,
      false,
    ]);
    expect(dropChoices(null, centavos(50000))).toHaveLength(3);
  });
});
