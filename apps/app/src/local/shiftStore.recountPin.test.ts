import { centavos, type PosStaff, type Shift } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { recountAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import { applySnapshot } from './apply';
import { nextCashBatch, settleCash } from './cashOutbox';
import { ANA, id, snapshotOf } from './fixtures.testing';
import { firstCount } from './recountPin';
import { createShiftCommands, readRecountBlock } from './shiftStore';

// #175 (proposed, "recontar-pin"): once the closer has seen "Debía haber" and the difference, a
// new count needs another manager's PIN on the spot; the server checks it, and the tablet asks
// for it before saving. The first count stays beside the recount.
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
const LUIS: PosStaff = { ...MAYA, id: id(323), display_name: 'Luis' };
const CARLA: PosStaff = { ...BETO, id: id(324), display_name: 'Carla' };
const DEVICE = id(900);
const FIRST = [{ denomination: centavos(50000), count: 1 }]; // $500.00
const AGAIN = [{ denomination: centavos(50000), count: 2 }]; // $1,000.00
const REASON = 'Faltó un billete';

const keysOf = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function closedBy(
  closer: PosStaff,
  staff: readonly PosStaff[] = [ANA, BETO, MAYA, LUIS, CARLA],
) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ staff: [...staff], open_orders: [] }));
  let now = Date.parse('2026-12-26T21:00:00Z');
  const as = (who: PosStaff) =>
    createShiftCommands(
      () => Promise.resolve(db),
      { staffId: who.id, deviceId: DEVICE },
      () => (now += 1000),
    );
  await as(closer).open(100000);
  const closed = await as(closer).close({ counted: FIRST, note: null });
  // the server has the close: a recount may follow it
  await db.query(`DELETE FROM shift_pending WHERE shift_id = ?`, [closed.id]);
  const docOf = async () => {
    const [row] = await db.query(`SELECT doc FROM pos_shift WHERE id = ?`, [closed.id]);
    return JSON.parse(String(row?.doc)) as Shift;
  };
  return { as, closed, docOf, db };
}

describe("the closer's recount needs another manager's PIN (#175)", () => {
  it('is refused on the tablet without one, and nothing changes', async () => {
    const { as, closed, docOf } = await closedBy(BETO);
    await expect(
      as(BETO).recount(closed.id, { counted: AGAIN, reason: REASON }),
    ).rejects.toMatchObject({ code: 'recount_needs_manager' });
    expect((await docOf()).close).toEqual(closed.close);
  });

  it('saves it with the manager and a proof of this very recount, forgets the key, and keeps the first count', async () => {
    const { as, closed, docOf } = await closedBy(BETO);
    const keys = keysOf();
    const key = keys.proofKey.slice();
    const again = await as(BETO).recount(closed.id, {
      counted: AGAIN,
      reason: REASON,
      approval: { staffId: MAYA.id, keys },
    });
    const close = again.close;
    expect(close).toMatchObject({
      by: BETO.id,
      counted_cash: 100000,
      recount_reason: REASON,
      authorized_by: MAYA.id,
    });
    const message = recountAuthorizationMessage(
      MAYA.id,
      DEVICE,
      closed.id,
      Date.parse(close?.at ?? ''),
      { by: BETO.id, countedCash: 100000, reason: REASON },
    );
    expect(close?.authorization_proof).toBe(await hmac(key, message));
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    // the first count stays on the tablet beside the recount, set once
    expect(firstCount(await docOf())).toEqual(closed.close);
  });

  it("takes no PIN of the closer's own, nor of someone who may not reopen", async () => {
    const own = await closedBy(MAYA);
    const ownKeys = keysOf();
    await expect(
      own.as(MAYA).recount(own.closed.id, {
        counted: AGAIN,
        reason: REASON,
        approval: { staffId: MAYA.id, keys: ownKeys },
      }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(ownKeys.proofKey.every((byte) => byte === 0)).toBe(true);
    // a manager counting their own shift follows the same rule: another manager allows it
    const byLuis = await own.as(MAYA).recount(own.closed.id, {
      counted: AGAIN,
      reason: REASON,
      approval: { staffId: LUIS.id, keys: keysOf() },
    });
    expect(byLuis.close?.authorized_by).toBe(LUIS.id);

    const cashier = await closedBy(BETO);
    await expect(
      cashier.as(BETO).recount(cashier.closed.id, {
        counted: AGAIN,
        reason: REASON,
        approval: { staffId: CARLA.id, keys: keysOf() },
      }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
  });

  // TM-2264 (proposed, "recuento-marcado"): the only manager with a PIN here uses her own
  it('the only manager with a PIN on this tablet saves her own recount with her own PIN', async () => {
    const alone = await closedBy(MAYA, [ANA, BETO, MAYA, CARLA, { ...LUIS, pin: null }]);
    const keys = keysOf();
    const again = await alone.as(MAYA).recount(alone.closed.id, {
      counted: AGAIN,
      reason: REASON,
      // the sheet knows the PINs (the tablet's vault): it says she is alone (`recountAlone`)
      approval: { staffId: MAYA.id, keys, alone: true },
    });
    expect(again.close).toMatchObject({
      by: MAYA.id,
      authorized_by: MAYA.id,
      counted_cash: 100000,
    });
    expect(again.close).not.toHaveProperty('alone');
    expect(keys.proofKey.every((byte) => byte === 0)).toBe(true);
    // a cashier alone with no manager never allows her own
    const cashier = await closedBy(BETO, [ANA, BETO, CARLA]);
    await expect(
      cashier.as(BETO).recount(cashier.closed.id, {
        counted: AGAIN,
        reason: REASON,
        approval: { staffId: BETO.id, keys: keysOf(), alone: true },
      }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
  });

  it('puts the first count back when the server found a second manager, and says so in its own words', async () => {
    // the tablet did not know Luis has a PIN; the server does, and refuses her own recount
    const { as, db, closed, docOf } = await closedBy(MAYA, [
      ANA,
      BETO,
      MAYA,
      { ...LUIS, pin: null },
    ]);
    await as(MAYA).recount(closed.id, {
      counted: AGAIN,
      reason: REASON,
      approval: { staffId: MAYA.id, keys: keysOf(), alone: true },
    });
    const batch = await nextCashBatch(db, closed.location_id, Date.now());
    expect(batch?.sent.shifts.map((s) => s.id)).toEqual([closed.id]);
    if (batch === null) return;
    await settleCash(db, batch, [
      {
        entity: 'shift',
        id: closed.id,
        outcome: 'rejected',
        code: 'needs_second_manager',
        message: 'the closer allowed her own recount',
      },
    ]);
    // the server stored nothing: the corte is the first count again, as the server holds it
    const doc = await docOf();
    expect(doc.close).toEqual(closed.close);
    expect(doc.close?.counted_cash).toBe(50000);
    expect(await readRecountBlock(db, closed.id)).toBe('recount_refused_second');
    // nothing waits for the server any more: pulls bring its copy again (a manager's fix)
    expect(await db.query(`SELECT 1 FROM shift_pending WHERE shift_id = ?`, [closed.id])).toEqual(
      [],
    );
    // her own PIN again is refused on the tablet, in the same words
    await expect(
      as(MAYA).recount(closed.id, {
        counted: AGAIN,
        reason: REASON,
        approval: { staffId: MAYA.id, keys: keysOf(), alone: true },
      }),
    ).rejects.toMatchObject({ code: 'recount_refused_second' });
    // the two-manager path is open: Luis allows it, and the notice goes
    const byLuis = await as(MAYA).recount(closed.id, {
      counted: AGAIN,
      reason: REASON,
      approval: { staffId: LUIS.id, keys: keysOf() },
    });
    expect(byLuis.close?.authorized_by).toBe(LUIS.id);
    expect(await readRecountBlock(db, closed.id)).toBe('shift_unsent');
  });

  it("a manager counting another person's shift needs no second PIN, as before", async () => {
    const { as, closed } = await closedBy(BETO);
    const again = await as(MAYA).recount(closed.id, { counted: AGAIN, reason: REASON });
    expect(again.close).toMatchObject({ by: MAYA.id, counted_cash: 100000 });
    expect(again.close?.authorized_by).toBeUndefined();
  });
});
