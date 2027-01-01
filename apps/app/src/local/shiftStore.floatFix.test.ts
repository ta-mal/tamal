import { centavos, type PosStaff, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { floatCorrectionAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { ANA, id, snapshotOf } from './fixtures.testing';
import { createShiftCommands, readCashDesk } from './shiftStore';

// TM-2258 ("fondo-corregir"): a mistyped opening float is corrected on Caja as a fact on the
// shift (never a cash movement). A manager corrects alone; a cashier with a manager's PIN, whose
// proof signs this very correction. The corte then sums from the corrected float.
const BETO: PosStaff = {
  ...ANA,
  id: id(321),
  display_name: 'Beto',
  role: 'cashier',
  permissions: ['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement'],
};
const MAYA: PosStaff = {
  ...BETO,
  id: id(322),
  display_name: 'Maya',
  role: 'manager',
  permissions: [...BETO.permissions, 'pos.reopen'],
};
const CARLA: PosStaff = { ...BETO, id: id(324), display_name: 'Carla' };
const DEVICE = id(900);
const REASON = 'Error de captura';

const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function openedBy(opener: PosStaff, float = 5000) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [ANA, BETO, MAYA, CARLA], open_orders: [] }));
  let now = Date.parse('2026-12-31T21:35:00Z');
  const as = (who: PosStaff) =>
    createShiftCommands(
      () => Promise.resolve(db),
      { staffId: who.id, deviceId: DEVICE },
      () => (now += 1000),
    );
  const opened = await as(opener).open(float);
  const docOf = async () => {
    const [row] = await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [opened.id]);
    return JSON.parse(String(row?.doc)) as Shift;
  };
  const movements = async () => (await db.query(`SELECT id FROM pos_cash_movement`)).length;
  const rev = async () => {
    const [row] = await db.query(`SELECT rev FROM shift_pending WHERE shift_id = ?`, [opened.id]);
    return Number(row?.rev ?? 0);
  };
  return { db, as, opened, docOf, movements, rev };
}

describe('correcting the opening float (TM-2258)', () => {
  it('a manager corrects it alone: a fact on the shift, no cash movement, the push queued', async () => {
    const { db, as, opened, docOf, movements, rev } = await openedBy(MAYA);
    const before = await rev();
    const fixed = await as(MAYA).correctFloat({ openingFloat: 50000, reason: REASON });
    expect(fixed.opening_float).toBe(5000); // the shift's own float never changes
    expect(fixed.float_corrections).toHaveLength(1);
    const [c] = fixed.float_corrections ?? [];
    expect(c).toMatchObject({ by: MAYA.id, opening_float: 50000, reason: REASON });
    expect(c?.authorized_by ?? null).toBeNull();
    expect(c?.authorization_proof ?? null).toBeNull();
    expect(c?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(c?.at ?? '')).toBeGreaterThan(Date.parse(opened.opened_at));
    expect(fixed.updated_at).toBe(c?.at);
    expect(await docOf()).toEqual(fixed);
    expect(await movements()).toBe(0);
    expect(await rev()).toBe(before + 1);
    // Caja's drawer sums from the corrected float
    expect((await readCashDesk(db, DEVICE))?.expected).toBe(50000);
  });

  it('closing after 50 -> 500 with one $500 bill has no difference (no false Sobra)', async () => {
    const { as } = await openedBy(MAYA);
    await as(MAYA).correctFloat({ openingFloat: 50000, reason: REASON });
    const closed = await as(MAYA).close({
      counted: [{ denomination: centavos(50000), count: 1 }],
      note: null,
    });
    expect(closed.close).toMatchObject({
      expected_cash: 50000,
      counted_cash: 50000,
      difference: 0,
      opening_float: 50000,
    });
  });

  it('a cashier needs a manager PIN; its proof signs this correction and the key is zeroed', async () => {
    const { as, opened, movements } = await openedBy(BETO);
    await expect(
      as(BETO).correctFloat({ openingFloat: 50000, reason: REASON }),
    ).rejects.toMatchObject({ code: 'permission_missing' });
    const keys = keysOf();
    const key = keys.proofKey.slice();
    const fixed = await as(BETO).correctFloat({
      openingFloat: 50000,
      reason: REASON,
      approval: { staffId: MAYA.id, keys },
    });
    const [c] = fixed.float_corrections ?? [];
    expect(c).toMatchObject({ by: BETO.id, authorized_by: MAYA.id, opening_float: 50000 });
    const message = floatCorrectionAuthorizationMessage(
      MAYA.id,
      DEVICE,
      opened.id,
      Date.parse(c?.at ?? ''),
      { correctionId: c?.id ?? '', by: BETO.id, openingFloat: 50000, reason: REASON },
    );
    expect(c?.authorization_proof).toBe(await hmac(key, message));
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    expect(await movements()).toBe(0);
  });

  it('takes no PIN of someone who may not reopen', async () => {
    const { as, docOf } = await openedBy(BETO);
    const keys = keysOf();
    await expect(
      as(BETO).correctFloat({
        openingFloat: 50000,
        reason: REASON,
        approval: { staffId: CARLA.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    expect((await docOf()).float_corrections ?? []).toHaveLength(0);
  });

  it('accepts 0, refuses a bad amount or an empty reason, and stops at 20 corrections', async () => {
    const { as, docOf } = await openedBy(MAYA);
    await expect(as(MAYA).correctFloat({ openingFloat: -1, reason: REASON })).rejects.toMatchObject(
      { code: 'invalid_amount' },
    );
    await expect(
      as(MAYA).correctFloat({ openingFloat: 50000, reason: '   ' }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await as(MAYA).correctFloat({ openingFloat: 0, reason: REASON });
    for (let i = 1; i < 20; i += 1) {
      await as(MAYA).correctFloat({ openingFloat: i, reason: REASON });
    }
    await expect(
      as(MAYA).correctFloat({ openingFloat: 50000, reason: REASON }),
    ).rejects.toMatchObject({ code: 'float_corrections_full' });
    expect((await docOf()).float_corrections).toHaveLength(20);
  });

  it('is refused with no open shift', async () => {
    const { as } = await openedBy(MAYA);
    await as(MAYA).close({ counted: [{ denomination: centavos(5000), count: 1 }], note: null });
    await expect(
      as(MAYA).correctFloat({ openingFloat: 50000, reason: REASON }),
    ).rejects.toMatchObject({ code: 'no_open_shift' });
  });
});
