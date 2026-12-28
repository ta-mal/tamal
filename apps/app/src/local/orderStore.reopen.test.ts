import { centavos, type Permission, type Shift, type Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { eventAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf, T0 } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readClosedChecks, readOrder } from './queries';

const WHO = {
  staffId: ANA.id,
  deviceId: id(900),
  folioPrefix: 'A',
  permissions: ['pos.sell', 'pos.pay'] as Permission[],
};
const MANAGER = id(301);
const COCINA: Station = {
  id: id(750),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const SHIFT: Shift = {
  id: id(700),
  location_id: LOCATION_ID,
  device_id: id(901),
  business_date: '2026-12-13',
  opened_at: T0,
  opened_by: id(300),
  opening_float: centavos(100000),
  status: 'open',
  close: null,
  updated_at: T0,
  flags: [],
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };

async function hmac(key: Uint8Array<ArrayBuffer>, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8(text))));
}

/** A paid, closed check of two tacos. */
async function closedCheck() {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_shifts: [SHIFT], staff: [ANA], stations: [COCINA] }));
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    WHO,
    () => (clock += 1000),
    () => driver,
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: PASTOR.id, qty: 2 },
  );
  const checkId = order.checks[0]?.id ?? '';
  const closed = await commands.pay(order.id, {
    checkId,
    method: 'cash',
    amount: 5000,
    tip: 0,
    tendered: 5000,
  });
  return { db, commands, closed };
}

const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });
const why = { reasonCode: 'add_items', note: null };

describe('finding a closed check to reopen (#727)', () => {
  it('lists the checks closed in the last 7 days, newest first, and not a reopened one', async () => {
    const { db, commands, closed } = await closedCheck();
    const closedAt = Date.parse(closed.closed_at ?? '');
    const found = await readClosedChecks(db, closedAt + 60_000);
    expect(found.map((o) => o.id)).toEqual([closed.id]);
    // Still there after 12 hours (TM-1844); 7 days and a second later it is no longer listed.
    expect(await readClosedChecks(db, closedAt + 13 * 3600_000)).toHaveLength(1);
    expect(await readClosedChecks(db, closedAt + 7 * 24 * 3600_000 + 1000)).toEqual([]);
    await commands.reopenOrder(closed.id, {
      ...why,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(await readClosedChecks(db, closedAt + 60_000)).toEqual([]);
  });
});

describe('reopening a closed check with a manager PIN (#727)', () => {
  it('reopens it with the manager, the reason and a proof made for this event, and forgets the key', async () => {
    const { db, commands, closed } = await closedCheck();
    expect(closed.status).toBe('closed');
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);

    const after = await commands.reopenOrder(closed.id, {
      ...why,
      authorizer: { staffId: MANAGER, keys },
    });

    // Open again, and not closed again by the save: nothing is due, yet the check stays open.
    expect(after.status).toBe('open');
    expect(after.reopen_count).toBe(1);
    expect(after.payments).toHaveLength(1);
    expect(after.closed_at).toBe(closed.closed_at);
    const event = after.events?.find((e) => e.kind === 'reopened');
    expect(event).toMatchObject({
      by: ANA.id,
      authorized_by: MANAGER,
      reason_code: 'add_items',
      device_id: WHO.deviceId,
      // #1090: the cycle this reopen starts.
      data: { cycle: 1 },
    });
    const at = Date.parse(event?.at ?? '');
    const message = eventAuthorizationMessage(
      MANAGER,
      WHO.deviceId,
      event?.id ?? '',
      at,
      'reopened',
      closed.id,
      1,
    );
    expect(event?.authorization_proof).toBe(await hmac(secret, message));
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    // On the disk, and waiting to be pushed.
    expect((await readOrder(db, closed.id))?.status).toBe('open');
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      closed.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
  });

  it('refuses an order that is not closed and still forgets the key', async () => {
    const { commands, closed } = await closedCheck();
    const keys = proofKey();
    await commands.reopenOrder(closed.id, { ...why, authorizer: { staffId: MANAGER, keys } });
    const again = proofKey();
    await expect(
      commands.reopenOrder(closed.id, { ...why, authorizer: { staffId: MANAGER, keys: again } }),
    ).rejects.toMatchObject({ code: 'order_not_closed' });
    expect(again.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('needs a reason and a manager', async () => {
    const { commands, closed } = await closedCheck();
    const keys = proofKey();
    await expect(
      commands.reopenOrder(closed.id, {
        reasonCode: '',
        note: null,
        authorizer: { staffId: MANAGER, keys },
      }),
    ).rejects.toMatchObject({ code: 'reason_needed' });
    expect(keys.proofKey.every((b) => b === 0)).toBe(true);
    const nobody = proofKey();
    await expect(
      commands.reopenOrder(closed.id, { ...why, authorizer: { staffId: '', keys: nobody } }),
    ).rejects.toMatchObject({ code: 'authorization_needed' });
    expect(nobody.proofKey.every((b) => b === 0)).toBe(true);
  });

  it('closes again on request once nothing is due, keeping the first close time', async () => {
    const { db, commands, closed } = await closedCheck();
    await commands.reopenOrder(closed.id, {
      ...why,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const done = await commands.closeAgain(closed.id);
    expect(done.status).toBe('closed');
    expect(done.closed_at).toBe(closed.closed_at);
    expect(done.events?.filter((e) => e.kind === 'closed')).toHaveLength(2);
    expect(done.reopen_count).toBe(1);
    expect((await readOrder(db, closed.id))?.status).toBe('closed');
  });

  it('keeps a typed note on the reopened event, trimmed, and refuses one over 500 characters', async () => {
    const { commands, closed } = await closedCheck();
    const authorizer = { staffId: MANAGER, keys: proofKey() };
    await expect(
      commands.reopenOrder(closed.id, {
        reasonCode: 'other',
        note: 'x'.repeat(501),
        authorizer: { staffId: MANAGER, keys: proofKey() },
      }),
    ).rejects.toMatchObject({ code: 'invalid' });
    const after = await commands.reopenOrder(closed.id, {
      reasonCode: 'other',
      note: '  La mesa 4 pidió otra ronda  ',
      authorizer,
    });
    expect(after.events?.find((e) => e.kind === 'reopened')?.note).toBe(
      'La mesa 4 pidió otra ronda',
    );
  });

  it('does not close again while a new dish is still owed', async () => {
    const { commands, closed } = await closedCheck();
    await commands.reopenOrder(closed.id, {
      ...why,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    const more = await commands.addDish(
      { orderId: closed.id, tableId: null },
      { menuItemId: PASTOR.id },
    );
    expect(more.status).toBe('open');
    expect((await commands.closeAgain(closed.id)).status).toBe('open');
  });
});

describe('a reopen another device made too (#803)', () => {
  // Pinned to the server's merge, `test_two_devices_reopening_the_same_check_make_one_reopening_
  // and_keep_both_events` in packages/pos-core/tests/test_merge_rules.py: two reopens of the same
  // closed check are ONE step (reopen_count 1, open, closed_at kept, both events stay); a close
  // again after it brings the check to closed on its first close time. The tablet counts the
  // same, so its view and the server's merge agree on step, status and instants; only the other
  // device's event and its later close arrive with the next pull.
  it('says what the server merges: count raised by one from what it holds, first close time kept', async () => {
    const { commands, closed } = await closedCheck();
    const reopened = await commands.reopenOrder(closed.id, {
      ...why,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    expect(reopened.reopen_count).toBe(1);
    expect(reopened.status).toBe('open');
    expect(reopened.closed_at).toBe(closed.closed_at);
    expect(reopened.events?.filter((e) => e.kind === 'reopened')).toHaveLength(1);
    const again = await commands.closeAgain(closed.id);
    expect(again.status).toBe('closed');
    expect(again.reopen_count).toBe(1);
    expect(again.closed_at).toBe(closed.closed_at);
  });
});
