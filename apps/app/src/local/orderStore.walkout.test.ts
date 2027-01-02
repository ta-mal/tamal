import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { type PinKeys, walkoutAuthorizationMessage } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0, VOID_MANAGER } from './fixtures.testing';
import { awaitingPickup } from './handedOut';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

/**
 * #1994 (proposed, "fuga-gerente"): "Se fue sin pagar" from the store: a manager's PIN every
 * time, the proof signed for the `walked_out` event and its cycle (the generic v3 event message,
 * the server's `pin.event_authorization_message`), the key forgotten after.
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
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const SHIFT: Shift = {
  id: id(702),
  location_id: LOCATION_ID,
  device_id: WHO.deviceId,
  business_date: '2026-12-16',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/** Two tacos sent, $20.00 paid in cash: $30.00 still owed. */
async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [{ ...PASTOR, station_id: COCINA.id }],
      staff: [ANA, VOID_MANAGER],
      open_shifts: [SHIFT],
    }),
  );
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  let order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  await commands.sendOrder(order.id);
  order = await commands.pay(order.id, {
    checkId: order.checks[0]?.id ?? '',
    method: 'cash',
    amount: 2000,
    tip: 0,
    tendered: 2000,
  });
  return { db, commands, order };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

describe('walkOut from the store (#1994)', () => {
  it("closes the bill with the manager's proof of the walked_out event, then forgets the key", async () => {
    const { db, commands, order } = await tablet();
    expect(order.totals.due).toBe(3000);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.walkOut(order.id, {
      note: 'salieron corriendo',
      authorizer: { staffId: MANAGER, keys },
    });

    expect(after.status).toBe('closed');
    expect(after.payments).toEqual(order.payments);
    const event = (after.events ?? []).find((e) => e.kind === 'walked_out');
    expect(event).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      note: 'salieron corriendo',
      data: { cycle: 0, amount: 3000 },
    });
    // round 1 (security): the v4 walkout message, which signs the amount that leaves the sales
    const message = walkoutAuthorizationMessage(
      MANAGER,
      WHO.deviceId,
      event?.id ?? '',
      Date.parse(event?.at ?? ''),
      { orderId: order.id, cycle: 0, amount: 3000 },
    );
    expect(event?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // The dishes stay cooked: nothing voided.
    expect((after.lines ?? []).every((l) => l.void == null)).toBe(true);
    expect((await readOrder(db, order.id))?.status).toBe('closed');
  });

  it('a take-out the guest walked out on never waits in "Para llevar" (#1817)', async () => {
    const { commands, order } = await tablet();
    const after = await commands.walkOut(order.id, {
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(after.status).toBe('closed');
    // the guest is gone: there is no bag to hand over, so it goes to "Cuentas cerradas"
    expect(awaitingPickup({ ...after, channel: 'takeout' })).toBe(false);
    // one that counts for nothing (no manager) leaves it waiting, as on the server
    const nobody = (after.events ?? []).map((e) =>
      e.kind === 'walked_out' ? { ...e, authorized_by: null } : e,
    );
    expect(awaitingPickup({ ...after, channel: 'takeout', events: nobody })).toBe(true);
  });

  it('refuses a person who may not void, and forgets the key', async () => {
    const { commands, order } = await tablet();
    const keys = proofKey();
    await expect(
      commands.walkOut(order.id, { note: null, authorizer: { staffId: ANA.id, keys } }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    const still = await commands.walkOut(order.id, {
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(still.status).toBe('closed');
  });
});
