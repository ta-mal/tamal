import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * TM-2330 (proposed, recommended default, waiter loop r170): a void with the reason "Se acabó"
 * and "Y marcar agotado" on. The ONE manager's PIN typed for the void also signs the sold-out
 * mark: two proofs from one typing, each for its own subject (`void` over the line,
 * `item_sold_out` over the dish), both naming that manager, at the same moment. The mark waits
 * for the server with its proof like a menu card's mark, and the server checks each proof as it
 * always does.
 */

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = VOID_MANAGER.id;
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const OUT = { reasonCode: 'out_of_stock', note: null, wasPrepared: false };

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function tablet() {
  const dish = TACO;
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA], menu_items: [dish], staff: [ANA, VOID_MANAGER] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  const added = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: dish.id },
  );
  await commands.sendOrder(added.id);
  return { db, commands, order: added, lineId: added.lines?.[0]?.id ?? '' };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function markOf(db: Awaited<ReturnType<typeof tablet>>['db'], itemId: string) {
  const [row] = await db.query(
    `SELECT is_available, changed_ms, authorized_by, proof, pin_session, until
       FROM availability_pending WHERE item_id = ?`,
    [itemId],
  );
  return row;
}

async function shownAvailable(db: Awaited<ReturnType<typeof tablet>>['db'], itemId: string) {
  const [row] = await db.query(
    `SELECT json_extract(doc, '$.is_available') AS available FROM menu_item WHERE id = ?`,
    [itemId],
  );
  return row?.available !== 0;
}

describe('a void with "Se acabó" that also marks the dish agotado (TM-2330)', () => {
  it('signs the void and the mark from the one PIN typing, both by that manager, then forgets the key', async () => {
    const { db, commands, order, lineId } = await tablet();
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const { order: after, marked } = await commands.voidDishSoldOut(order.id, lineId, {
      ...OUT,
      authorizer: { staffId: MANAGER, keys },
    });

    expect(marked).toBe(true);
    const voided = after.lines?.[0]?.void;
    expect(voided).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      reason_code: 'out_of_stock',
    });
    const at = Date.parse(voided?.at ?? '');
    expect(voided?.authorization_proof).toBe(
      await hmac(secret, authorizationMessage(MANAGER, WHO.deviceId, 'void', lineId, at)),
    );

    // The mark: the same manager, the same moment, its own subject over the dish.
    const mark = await markOf(db, TACO.id);
    expect(mark).toMatchObject({ is_available: 0, authorized_by: MANAGER, until: 'day_end' });
    expect(mark?.pin_session ?? null).toBeNull();
    expect(Number(mark?.changed_ms)).toBe(at);
    expect(mark?.proof).toBe(
      await hmac(secret, authorizationMessage(MANAGER, WHO.deviceId, 'item_sold_out', TACO.id, at)),
    );
    // Neither proof passes for the other.
    expect(mark?.proof).not.toBe(voided?.authorization_proof);
    expect(await shownAvailable(db, TACO.id)).toBe(false);
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('a void the tablet refuses marks nothing and still forgets the key', async () => {
    const { db, commands, order, lineId } = await tablet();
    const keys = proofKey();
    // Ana cannot allow a void: the approver is refused, so no mark is made either.
    await expect(
      commands.voidDishSoldOut(order.id, lineId, { ...OUT, authorizer: { staffId: ANA.id, keys } }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(await markOf(db, TACO.id)).toBeUndefined();
    expect(await shownAvailable(db, TACO.id)).toBe(true);
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('a dish already agotado keeps its own mark ("Hasta que lo quite" is never cut to "Por hoy")', async () => {
    const { db, commands, order, lineId } = await tablet();
    // Marked agotado (by the kitchen, on another tablet) after the table sent it.
    await db.batch([
      {
        sql: `UPDATE menu_item SET doc = json_set(doc, '$.is_available', json('false')) WHERE id = ?`,
        params: [TACO.id],
      },
    ]);
    const keys = proofKey();
    const { marked } = await commands.voidDishSoldOut(order.id, lineId, {
      ...OUT,
      authorizer: { staffId: MANAGER, keys },
    });
    expect(marked).toBe(true);
    expect(await markOf(db, TACO.id)).toBeUndefined();
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it("asks a manager PIN every time (D4): with nobody's PIN it marks nothing and voids nothing", async () => {
    const { db, commands, order, lineId } = await tablet();
    await expect(
      commands.voidDishSoldOut(order.id, lineId, { ...OUT, authorizer: null }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
    expect(await markOf(db, TACO.id)).toBeUndefined();
    expect((await readOrder(db, order.id))?.lines?.[0]?.void ?? null).toBeNull();
  });
});
