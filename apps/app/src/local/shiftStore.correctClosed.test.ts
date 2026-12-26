import { centavos, type PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PinKeys } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { createShiftCommands, readCashDesk } from './shiftStore';

/**
 * #1530 (proposed, recommended default): correcting a receipt of a closed corte's cash is a
 * manager's (`pos.reopen`), as the server holds it (#1524, #1527), so the tablet asks the PIN
 * before it saves, never after: no correction is left held for a manager she did not expect.
 * One PIN covers what she lacks; a receipt of the open shift's own cash asks nothing new.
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
/** May open a shift but not record cash: a manager's PIN allows each movement (#1028). */
const LUZ: PosStaff = {
  ...ANA,
  id: id(303),
  display_name: 'Luz',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift'],
};
/** May reopen but not record cash: allows the closed corte's part only. */
const SUPERVISOR: PosStaff = {
  ...ANA,
  id: id(304),
  display_name: 'Supervisor',
  role: 'manager',
  permissions: ['pos.sell', 'pos.shift', 'pos.reopen'],
};
const DEVICE = id(900);
const COUNT = [{ denomination: centavos(50000), count: 1 }];
const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const FIX = { rightAmount: 2000, reasonCode: 'waiter_hand_in' } as const;

/**
 * Ana took 35.00 at her table; the manager closed leaving it; Beto opened the next shift and
 * received it with the manager's PIN. Then Ana took 25.00 more in Beto's shift and handed it over.
 */
async function receivedFromClosed() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ staff: [ANA, BETO, GERENTE, LUZ, SUPERVISOR], open_orders: [] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const tick = () => (clock += 1000);
  const as = (who: PosStaff) =>
    createShiftCommands(() => Promise.resolve(db), { staffId: who.id, deviceId: DEVICE }, tick);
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
  const charge = async (table: number, qty: number, amount: number) => {
    const order = await waiter.addDish(
      { orderId: null, tableId: id(table) },
      { menuItemId: PASTOR.id, qty },
    );
    await waiter.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount,
      tip: 0,
      tendered: amount,
    });
  };
  await as(BETO).open(50000);
  await charge(401, 2, 5000);
  await as(GERENTE).close({ counted: COUNT, note: null });
  await as(BETO).open(20000);
  const [left] = await as(BETO).receiveLeftHandIn(ANA.id, { staffId: GERENTE.id, keys: keysOf() });
  if (left === undefined) throw new Error('no receipt of the closed corte');
  await charge(401, 1, 2500); // the first bill is paid: the table takes a new one
  const own = await as(BETO).receiveHandIn(ANA.id);
  const corrections = async () =>
    ((await readCashDesk(db, DEVICE))?.movements ?? []).filter((m) => m.kind === 'correction');
  return { db, as, left, own, corrections };
}

describe('a correction of a closed corte’s receipt asks a manager first (#1530)', () => {
  it('a cashier who may not reopen is refused without a PIN, and nothing is saved', async () => {
    const { as, left, corrections } = await receivedFromClosed();
    await expect(as(BETO).correct(left.id, FIX)).rejects.toMatchObject({
      code: 'permission_missing',
    });
    expect(await corrections()).toEqual([]);
  });

  it('with a manager’s PIN it is saved signed by the manager, so the server does not hold it', async () => {
    const { as, left, corrections } = await receivedFromClosed();
    const keys = keysOf();
    const fix = await as(BETO).correct(left.id, {
      ...FIX,
      approval: { staffId: GERENTE.id, keys },
    });
    expect(fix).toMatchObject({
      kind: 'correction',
      corrects_id: left.id,
      amount: 2000 - left.amount,
      created_by: BETO.id,
      authorized_by: GERENTE.id,
    });
    expect(typeof fix.authorization_proof).toBe('string');
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    expect(await corrections()).toHaveLength(1);
  });

  it('the PIN of someone who may not reopen does not allow it', async () => {
    const { as, left, corrections } = await receivedFromClosed();
    const keys = keysOf();
    await expect(
      as(BETO).correct(left.id, { ...FIX, approval: { staffId: BETO.id, keys } }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    expect(await corrections()).toEqual([]);
  });

  it('one PIN covers both: its owner must hold what the person lacks, cash and reopen', async () => {
    const { as, left, corrections } = await receivedFromClosed();
    // Luz lacks both: a cashier's PIN (cash only) or a supervisor's (reopen only) is not enough
    for (const approver of [BETO, SUPERVISOR]) {
      await expect(
        as(LUZ).correct(left.id, { ...FIX, approval: { staffId: approver.id, keys: keysOf() } }),
      ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    }
    expect(await corrections()).toEqual([]);
    const fix = await as(LUZ).correct(left.id, {
      ...FIX,
      approval: { staffId: GERENTE.id, keys: keysOf() },
    });
    expect(fix).toMatchObject({ created_by: LUZ.id, authorized_by: GERENTE.id });
  });

  it('Caja knows which fixes are a manager’s; the open shift’s own receipt asks nothing new', async () => {
    const { db, as, left, own, corrections } = await receivedFromClosed();
    const desk = await readCashDesk(db, DEVICE);
    expect([...(desk?.managerFixes ?? new Set(['missing']))]).toEqual([left.id]);
    // her own receipt: the cashier corrects it alone, as before
    const fix = await as(BETO).correct(own.id, { rightAmount: 2000, reasonCode: own.reason_code });
    expect(fix.authorized_by).toBeUndefined();
    // a manager at the register needs no other PIN for the closed corte's receipt either
    const mine = await as(GERENTE).correct(left.id, FIX);
    expect(mine.authorized_by).toBeUndefined();
    expect(await corrections()).toHaveLength(2);
  });
});
