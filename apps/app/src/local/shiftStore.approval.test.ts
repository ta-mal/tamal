import type { PosStaff } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { cashMovementAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { ANA, id, snapshotOf } from './fixtures.testing';
import { createShiftCommands } from './shiftStore';

// #1028 (#175's leftover): a person without `pos.cash_movement` records or corrects a cash
// movement with a manager's PIN on the spot, as a reversal or a void is allowed.
const OPENER: PosStaff = {
  ...ANA,
  id: id(311),
  display_name: 'Omar',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift'],
};
const MANAGER: PosStaff = {
  ...OPENER,
  id: id(312),
  display_name: 'Marta',
  role: 'manager',
  permissions: [...OPENER.permissions, 'pos.cash_movement'],
};
const DEVICE = id(900);

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const OUT = { kind: 'cash_out', amount: 4500, reasonCode: 'supplies' } as const;

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, OPENER, MANAGER], open_orders: [] }));
  let now = Date.parse('2026-12-13T18:00:00Z');
  const as = (who: PosStaff) =>
    createShiftCommands(
      () => Promise.resolve(db),
      { staffId: who.id, deviceId: DEVICE },
      () => (now += 1000),
    );
  await as(OPENER).open(100000);
  return { db, as };
}

describe('a cash movement allowed by a manager on the spot (#1028)', () => {
  it('without the permission and without a manager it is refused', async () => {
    const { as } = await tablet();
    await expect(as(OPENER).record(OUT)).rejects.toMatchObject({ code: 'permission_missing' });
  });

  it('saves the movement as the asker with the manager and a proof made for it, and forgets the key', async () => {
    const { db, as } = await tablet();
    const keys = keysOf();
    const key = keys.proofKey.slice();
    const saved = await as(OPENER).record({ ...OUT, approval: { staffId: MANAGER.id, keys } });
    expect(saved).toMatchObject({ created_by: OPENER.id, authorized_by: MANAGER.id });
    // #1030: the proof signs the kind and the amount (message v2)
    const message = cashMovementAuthorizationMessage(
      MANAGER.id,
      DEVICE,
      saved.id,
      Date.parse(saved.created_at),
      {
        kind: 'cash_out',
        amount: 4500,
        shiftId: saved.shift_id,
        createdBy: saved.created_by,
        reasonCode: 'supplies',
        correctsId: null,
        expenseCategoryId: null,
        note: null,
      },
    );
    expect(saved.authorization_proof).toBe(await hmac(key, message));
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    const [row] = await db.query(`SELECT doc FROM pos_cash_movement WHERE id = ?`, [saved.id]);
    expect(JSON.parse(String(row?.doc))).toMatchObject({ authorized_by: MANAGER.id });
    const [queued] = await db.query(`SELECT movement_id FROM cash_pending WHERE movement_id = ?`, [
      saved.id,
    ]);
    expect(queued).toBeDefined();
  });

  it('refuses an approver who may not allow it, and forgets the key', async () => {
    const { as } = await tablet();
    const keys = keysOf();
    await expect(
      as(OPENER).record({ ...OUT, approval: { staffId: OPENER.id, keys } }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
  });

  it('a person who may does not need it: the movement carries no authorizer', async () => {
    const { as } = await tablet();
    const keys = keysOf();
    const saved = await as(MANAGER).record({ ...OUT, approval: { staffId: MANAGER.id, keys } });
    expect(saved.authorized_by).toBeUndefined();
    expect(saved.authorization_proof).toBeUndefined();
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
  });

  it('a correction is allowed the same way, and no proof is made for one that is refused', async () => {
    const { as } = await tablet();
    const first = await as(MANAGER).record(OUT);
    const keys = keysOf();
    const key = keys.proofKey.slice();
    const fixed = await as(OPENER).correct(first.id, {
      rightAmount: 450,
      reasonCode: 'typo',
      approval: { staffId: MANAGER.id, keys },
    });
    expect(fixed).toMatchObject({ corrects_id: first.id, authorized_by: MANAGER.id });
    expect(fixed.authorization_proof).toHaveLength(44);
    // #1032: the proof signs the movement it corrects, its shift, its reason and its asker
    const message = cashMovementAuthorizationMessage(
      MANAGER.id,
      DEVICE,
      fixed.id,
      Date.parse(fixed.created_at),
      {
        kind: 'correction',
        amount: fixed.amount,
        shiftId: fixed.shift_id,
        createdBy: OPENER.id,
        reasonCode: 'typo',
        correctsId: first.id,
        expenseCategoryId: fixed.expense_category_id ?? null,
        note: fixed.note ?? null,
      },
    );
    expect(fixed.amount).toBe(4050); // the signed effect on the drawer
    expect(fixed.authorization_proof).toBe(await hmac(key, message));
    const again = keysOf();
    await expect(
      as(OPENER).correct(first.id, {
        rightAmount: 450,
        reasonCode: '',
        approval: { staffId: MANAGER.id, keys: again },
      }),
    ).rejects.toMatchObject({ code: 'reason_required' });
    expect(again.proofKey.every((byte) => byte === 0)).toBe(true);
  });
});
