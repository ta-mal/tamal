import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { eventAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0, VOID_MANAGER } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
/** Holds `pos.void` but left the restaurant: their PIN allows nothing. */
const RETIRED_MANAGER = { ...VOID_MANAGER, id: id(398), is_active: false };
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const TACO = { ...PASTOR, station_id: COCINA.id };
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

async function tablet() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [TACO],
      staff: [ANA, VOID_MANAGER, RETIRED_MANAGER],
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
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: TACO.id },
  );
  return { db, commands, order };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

describe('cancelling a whole order (#168)', () => {
  it('after a dish was sent, stores the cancel with the manager and a proof made for its event, then forgets the key', async () => {
    const { db, commands, order } = await tablet();
    await commands.sendOrder(order.id);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.cancelOrder(order.id, {
      reasonCode: 'guest_left',
      note: 'se fueron sin pedir',
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys },
    });

    expect(after.status).toBe('cancelled');
    expect(after.cancelled_at).toBeTruthy();
    const event = (after.events ?? []).find((e) => e.kind === 'cancelled');
    expect(event).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      reason_code: 'guest_left',
      note: 'se fueron sin pedir',
      // #1090: the cycle this cancel ends (never reopened: 0).
      data: { cycle: 0 },
    });
    const message = eventAuthorizationMessage(
      MANAGER,
      WHO.deviceId,
      event?.id ?? '',
      Date.parse(event?.at ?? ''),
      'cancelled',
      order.id,
      0,
    );
    // #1082: the reopen's message (same event, instant and order) is not this proof.
    const asReopen = eventAuthorizationMessage(
      MANAGER,
      WHO.deviceId,
      event?.id ?? '',
      Date.parse(event?.at ?? ''),
      'reopened',
      order.id,
      0,
    );
    expect(event?.authorization_proof).not.toBe(await hmac(secret, asReopen));
    // #1090: nor is the same cancel signed for another cycle.
    const otherCycle = eventAuthorizationMessage(
      MANAGER,
      WHO.deviceId,
      event?.id ?? '',
      Date.parse(event?.at ?? ''),
      'cancelled',
      order.id,
      1,
    );
    expect(event?.authorization_proof).not.toBe(await hmac(secret, otherCycle));
    expect(event?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // The sent dishes are voided with the answer to "was it made" (#1036): here, not made.
    expect(after.lines?.[0]?.void).toMatchObject({ was_prepared: false, authorized_by: MANAGER });
    // On the disk and waiting to be pushed.
    expect((await readOrder(db, order.id))?.status).toBe('cancelled');
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      order.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
  });

  it('asks for a manager once the kitchen has a dish, and refuses without one', async () => {
    const { commands, order } = await tablet();
    await commands.sendOrder(order.id);
    await expect(
      commands.cancelOrder(order.id, { reasonCode: 'guest_left', note: null }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
  });

  it('needs nobody when no dish was sent and nothing was paid, like taking back an unsent line', async () => {
    const { commands, order } = await tablet();
    const after = await commands.cancelOrder(order.id, {
      reasonCode: 'opened_by_mistake',
      note: null,
    });
    expect(after.status).toBe('cancelled');
    const event = (after.events ?? []).find((e) => e.kind === 'cancelled');
    expect(event?.authorized_by ?? null).toBeNull();
    expect(event?.authorization_proof ?? null).toBeNull();
  });

  it('refuses an order with a payment that stands: reverse it first', async () => {
    const { commands, order } = await tablet();
    await commands.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 100,
      tip: 0,
      tendered: 100,
    });
    const keys = proofKey();
    const failure = await commands
      .cancelOrder(order.id, {
        reasonCode: 'x',
        note: null,
        authorizer: { staffId: MANAGER, keys },
      })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PosError);
    expect(failure).toMatchObject({ code: 'order_has_payments' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('after a payment was reversed, still needs a manager (money moved), and cancels with one', async () => {
    const { commands, order } = await tablet();
    const paid = await commands.pay(order.id, {
      checkId: order.checks[0]?.id ?? '',
      method: 'cash',
      amount: 100,
      tip: 0,
      tendered: 100,
    });
    await commands.reversePayment(order.id, paid.payments?.[0]?.id ?? '', {
      reasonCode: 'x',
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    await expect(
      commands.cancelOrder(order.id, { reasonCode: 'guest_left', note: null }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
    const after = await commands.cancelOrder(order.id, {
      reasonCode: 'guest_left',
      note: null,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(after.status).toBe('cancelled');
  });

  it('refuses a PIN of someone who may not void, is retired or is unknown, and makes no proof', async () => {
    const { db, commands, order } = await tablet();
    await commands.sendOrder(order.id);
    for (const staffId of [ANA.id, id(399), RETIRED_MANAGER.id]) {
      const keys = proofKey();
      await expect(
        commands.cancelOrder(order.id, {
          reasonCode: 'guest_left',
          note: null,
          wasPrepared: false,
          authorizer: { staffId, keys },
        }),
      ).rejects.toMatchObject({ code: 'approver_not_allowed' });
      expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    }
    const line = (await readOrder(db, order.id))?.lines?.[0];
    expect(line?.void ?? null).toBeNull();
    const keys = proofKey();
    await expect(
      commands.voidDish(order.id, line?.id ?? '', {
        reasonCode: 'x',
        note: null,
        wasPrepared: false,
        authorizer: { staffId: ANA.id, keys },
      }),
    ).rejects.toMatchObject({ code: 'approver_not_allowed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    expect((await readOrder(db, order.id))?.status).toBe('open');
  });

  it('refuses an order that is already cancelled and never leaves the key in the message', async () => {
    const { commands, order } = await tablet();
    await commands.cancelOrder(order.id, { reasonCode: 'opened_by_mistake', note: null });
    const keys = proofKey();
    const secret = toBase64(keys.proofKey);
    const failure = await commands
      .cancelOrder(order.id, {
        reasonCode: 'x',
        note: null,
        authorizer: { staffId: MANAGER, keys },
      })
      .catch((e: unknown) => e);
    expect(failure).toMatchObject({ code: 'order_not_open' });
    expect((failure as Error).message).not.toContain(secret);
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
  });
});
