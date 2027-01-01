import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readShiftReport } from './shiftReport';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * TM-2105 (proposed): a bill paid partly in US dollars at the register. Caja's drawer expects the
 * pesos without the guest's dollars and the dollars apart; the close writes the dollars counted
 * and expected; the corte reads them.
 */
const BETO: PosStaff = {
  ...ANA,
  id: id(301),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const DEVICE = id(900);
const FLOAT = 50000;

async function paidInDollars() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO], open_orders: [] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const who = { staffId: BETO.id, deviceId: DEVICE };
  const cashier = createShiftCommands(() => Promise.resolve(db), who, tick);
  const shift = await cashier.open(FLOAT);
  const register = createOrderCommands(
    () => Promise.resolve(db),
    { ...who, folioPrefix: 'A', permissions: BETO.permissions },
    tick,
  );
  // two tacos, $50.00: US$2.00 at 17.25 ($34.50), then $15.50 in pesos with a $20 bill
  const order = await register.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const checkId = order.checks[0]?.id ?? '';
  await register.pay(order.id, {
    checkId,
    method: 'cash',
    amount: 3450,
    tip: 0,
    usd: { amount: 200, rate: '17.25' },
  });
  await register.pay(order.id, { checkId, method: 'cash', amount: 1550, tip: 0, tendered: 2000 });
  return { db, cashier, shift };
}

describe('dollars in the drawer', () => {
  it('Caja expects the pesos without the guest’s dollars, and the dollars apart', async () => {
    const { db } = await paidInDollars();
    const desk = await readCashDesk(db, DEVICE);
    expect(desk?.expected).toBe(FLOAT + 1550);
    expect(desk?.expectedUsd).toBe(200);
  });

  it('the close writes the dollars counted and expected, and the corte reads them', async () => {
    const { db, cashier, shift } = await paidInDollars();
    const closed = await cashier.close({
      counted: [
        { denomination: centavos(50000), count: 1 },
        { denomination: centavos(1000), count: 1 },
        { denomination: centavos(500), count: 1 },
        { denomination: centavos(50), count: 1 },
      ],
      note: null,
      countedUsd: 100,
    });
    expect(closed.close).toMatchObject({
      expected_cash: FLOAT + 1550,
      counted_usd: 100,
      expected_usd: 200,
    });
    const read = await readShiftReport(db, shift.id);
    expect(read?.report).toMatchObject({
      expected_usd: 200,
      counted_usd: 100,
      usd_difference: -100,
    });
  });
});
