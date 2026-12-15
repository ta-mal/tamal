import type { Permission, PosStaff, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { AGUA, ANA, GRINGA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

// #929 item 1: a join signs for what the person who typed the PIN may allow. The sheet offers
// only the right people, but the store does not trust the sheet (the server flags
// `permission_missing` otherwise, and a tablet must not make a proof that will be refused).
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

const person = (n: number, permissions: Permission[], extra: Partial<PosStaff> = {}): PosStaff => ({
  ...ANA,
  id: id(n),
  display_name: `Gerente ${String(n)}`,
  role: 'manager',
  permissions,
  ...extra,
});
const BOTH = person(301, ['pos.sell', 'pos.void', 'pos.discount']);
const VOID_ONLY = person(302, ['pos.sell', 'pos.void']);
const DISCOUNT_ONLY = person(303, ['pos.sell', 'pos.discount']);
const RETIRED = person(304, ['pos.sell', 'pos.void', 'pos.discount'], { is_active: false });
const STRANGER = id(399);

/** A waiter who may only sell, with a discounted dish on table 1 (sent when `sent`). */
async function tablet(sent: boolean) {
  const who = {
    staffId: ANA.id,
    deviceId: id(900),
    folioPrefix: 'A',
    permissions: ['pos.sell'] as Permission[],
  };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      menu_items: [PASTOR, GRINGA, AGUA],
      staff: [ANA, BOTH, VOID_ONLY, DISCOUNT_ONLY, RETIRED],
      stations: [COCINA],
      tables: [
        { id: id(401), area_id: id(400), label: '1', version: 1 },
        { id: id(402), area_id: id(400), label: '2', version: 1 },
      ],
      open_orders: [],
    }),
  );
  let clock = Date.parse('2026-12-14T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  const a = await commands.addDish({ orderId: null, tableId: id(401) }, { menuItemId: GRINGA.id });
  const b = await commands.addDish({ orderId: null, tableId: id(402) }, { menuItemId: PASTOR.id });
  await commands.discountLine(a.id, a.lines?.[0]?.id ?? '', {
    kind: 'percent',
    percent: '10',
    reasonCode: 'regular_customer',
    authorizer: { staffId: BOTH.id, keys: proofKey() },
  });
  if (sent) await commands.sendOrder(a.id);
  return { db, commands, a, b };
}

describe('a join signs only for people who may allow it (#929)', () => {
  it.each([
    ['holds only pos.void, for a discount', false, VOID_ONLY.id],
    ['holds only pos.discount, for a dish already sent', true, DISCOUNT_ONLY.id],
    ['is no longer active', true, RETIRED.id],
    ['is not on this device', true, STRANGER],
  ])('refuses a PIN of someone who %s, and joins nothing', async (_why, sent, staffId) => {
    const { db, commands, a, b } = await tablet(sent);
    const keys = proofKey();
    await expect(commands.mergeOrders(a.id, b.id, { staffId, keys })).rejects.toMatchObject({
      code: 'approver_not_allowed',
    });
    expect(keys.proofKey.every((x) => x === 0)).toBe(true);
    expect((await readOrder(db, a.id))?.merged_into_order_id ?? null).toBeNull();
    expect((await readOrder(db, b.id))?.lines).toHaveLength(1);
  });

  it('joins with a PIN of someone who holds each permission the join needs', async () => {
    const { commands, a, b } = await tablet(true);
    const joined = await commands.mergeOrders(a.id, b.id, { staffId: BOTH.id, keys: proofKey() });
    expect(joined.lines?.some((l) => l.menu_item_id === GRINGA.id && l.discount != null)).toBe(
      true,
    );
  });

  it('asks only for the permission the join needs', async () => {
    const { commands, a, b } = await tablet(false);
    const joined = await commands.mergeOrders(a.id, b.id, {
      staffId: DISCOUNT_ONLY.id,
      keys: proofKey(),
    });
    expect(joined.lines).toHaveLength(2);
  });
});
