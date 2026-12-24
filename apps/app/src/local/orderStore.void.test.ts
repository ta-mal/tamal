import type { Permission, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

async function tablet(who: typeof WHO = WHO) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ stations: [COCINA], menu_items: [TACO], staff: [ANA, VOID_MANAGER] }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  const added = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id },
  );
  return { db, commands, order: added };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

describe('voiding with no PIN, by a person who may void (#1216)', () => {
  const input = {
    reasonCode: 'customer_changed_mind',
    note: null,
    wasPrepared: false,
    authorizer: null,
  };

  it('a waiter without pos.void is refused and the dish stays', async () => {
    const { db, commands, order } = await tablet();
    await commands.sendOrder(order.id);
    const lineId = order.lines?.[0]?.id ?? '';
    await expect(commands.voidDish(order.id, lineId, input)).rejects.toMatchObject({
      code: 'approver_not_allowed',
    });
    const stored = await readOrder(db, order.id);
    expect(stored?.lines?.[0]?.void ?? null).toBeNull();
  });

  it('a manager voids with no approver and no proof: only their own name', async () => {
    const { commands, order } = await tablet({
      ...WHO,
      staffId: MANAGER,
      permissions: ['pos.sell', 'pos.void'],
    });
    await commands.sendOrder(order.id);
    const lineId = order.lines?.[0]?.id ?? '';
    const after = await commands.voidDish(order.id, lineId, input);
    const voided = after.lines?.[0]?.void;
    expect(voided).toMatchObject({ by: MANAGER, authorized_by: null });
    expect(voided?.authorization_proof ?? null).toBeNull();
  });
});

describe('voiding a sent dish (#168)', () => {
  it('stores the void with the manager and a proof made for this line and instant, then forgets the key', async () => {
    const { db, commands, order } = await tablet();
    await commands.sendOrder(order.id);
    const lineId = order.lines?.[0]?.id ?? '';
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.voidDish(order.id, lineId, {
      reasonCode: 'customer_changed_mind',
      note: null,
      wasPrepared: true,
      authorizer: { staffId: MANAGER, keys },
    });

    const line = after.lines?.[0];
    expect(line?.void).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      reason_code: 'customer_changed_mind',
      was_prepared: true,
    });
    const at = Date.parse(line?.void?.at ?? '');
    const message = authorizationMessage(MANAGER, WHO.deviceId, 'void', lineId, at);
    expect(line?.void?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);

    // On the disk and waiting to be pushed.
    expect((await readOrder(db, order.id))?.lines?.[0]?.void?.authorized_by).toBe(MANAGER);
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      order.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
  });

  it('refuses a line nobody sent and still forgets the key', async () => {
    const { commands, order } = await tablet();
    const keys = proofKey();
    await expect(
      commands.voidDish(order.id, order.lines?.[0]?.id ?? '', {
        reasonCode: 'x',
        note: null,
        wasPrepared: false,
        authorizer: { staffId: MANAGER, keys },
      }),
    ).rejects.toBeInstanceOf(PosError);
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('never leaves the key or the proof in an error message', async () => {
    const { commands, order } = await tablet();
    await commands.sendOrder(order.id);
    const keys = proofKey();
    const secret = toBase64(keys.proofKey);
    const lineId = order.lines?.[0]?.id ?? '';
    const input = { reasonCode: 'x', note: null, wasPrepared: false };
    await commands.voidDish(order.id, lineId, { ...input, authorizer: { staffId: MANAGER, keys } });
    const again = proofKey();
    const failure = await commands
      .voidDish(order.id, lineId, { ...input, authorizer: { staffId: MANAGER, keys: again } })
      .catch((e: unknown) => e);
    expect((failure as Error).message).not.toContain(secret);
    expect(again.proofKey.every((b) => b === 0)).toBe(true);
  });
});
