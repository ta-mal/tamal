import type { Order, Permission, PosStaff, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { canCloseAtZero, closeAtZero } from './closeAtZero';
import { ANA, GRINGA, id, LOCATION_ID, shiftOf, snapshotOf } from './fixtures.testing';
import { createOrderCommands, PosError } from './orderStore';
import { messageOf } from '../modules/pos/useOrderActions';
import { S } from '../strings';
import { readOrder } from './queries';
import { localShiftReport } from './shiftReport';

/**
 * #1854 (proposed, recommended default "cerrar-en-cero", waiter loop r58): a staff meal is the
 * whole bill at 100 % off, "Comida de personal". At $0.00 the bill closes with one tap and no
 * payment ("Cerrar cuenta · $0.00"): it is a closed bill like a paid one, whose `closed` event
 * names the dishes it saw (the server flags a dish no close saw), and the corte counts its
 * discount, never a cancel or waste. An empty bill is not closed this way: it is cancelled.
 */
const COCINA: Station = {
  id: id(700),
  name: 'Cocina',
  kind: 'kitchen',
  location_id: LOCATION_ID,
  version: 1,
};
const driver: PrintDriver = { print: () => Promise.resolve({ ok: true }) };
const LAURA = {
  ...ANA,
  id: id(301),
  display_name: 'Laura',
  role: 'manager',
  permissions: ['pos.sell', 'pos.pay', 'pos.discount', 'pos.void'],
} satisfies PosStaff;

/** A tablet whose person holds `permissions`, with 4 Gringa de pastor sent on one table. */
async function tablet(permissions: Permission[]) {
  const who = { staffId: LAURA.id, deviceId: id(900), folioPrefix: 'A', permissions };
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({ menu_items: [GRINGA], staff: [ANA, LAURA], stations: [COCINA] }),
  );
  let clock = Date.parse('2026-12-14T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    who,
    () => (clock += 1000),
    () => driver,
  );
  const order = await commands.addDish(
    { orderId: null, tableId: id(401) },
    { menuItemId: GRINGA.id, qty: 4 },
  );
  await commands.sendOrder(order.id);
  return { db, commands, order };
}

const STAFF_MEAL = { kind: 'percent', percent: '100', reasonCode: 'staff_meal' } as const;

describe('Cerrar cuenta · $0.00 (#1854)', () => {
  it('a staff meal at 100 % off closes with one tap and no payment, naming the dishes it saw', async () => {
    const { db, commands, order } = await tablet(['pos.sell', 'pos.pay', 'pos.discount']);
    const free = await commands.discountOrder(order.id, STAFF_MEAL);
    expect(free.totals).toMatchObject({ gross: 26000, discount: 26000, total: 0, due: 0 });

    const closed = await commands.closeAtZero(order.id);

    expect(closed.status).toBe('closed');
    expect(closed.closed_at).toBeTruthy();
    expect(closed.payments ?? []).toEqual([]);
    expect(closed.discount).toMatchObject({ reason_code: 'staff_meal', percent: '100' });
    const close = (closed.events ?? []).filter((e) => e.kind === 'closed');
    expect(close).toHaveLength(1);
    expect(close[0]).toMatchObject({ by: LAURA.id, data: { line_ids: [order.lines?.[0]?.id] } });
    // the kitchen keeps the dishes as sent and sold: nothing is voided
    expect((closed.lines ?? []).every((l) => l.void == null && l.sent_at != null)).toBe(true);
    expect((await readOrder(db, order.id))?.status).toBe('closed');
  });

  it('the corte counts it as a closed bill and its discount, never a cancel or waste', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.pay', 'pos.discount']);
    await commands.discountOrder(order.id, STAFF_MEAL);
    const closed = await commands.closeAtZero(order.id);
    const shift = shiftOf(1, { business_date: '2026-12-14', opened_at: '2026-12-14T17:00:00Z' });
    const report = localShiftReport({
      shift,
      shifts: [shift],
      orders: [closed],
      movements: [],
      names: {},
      locationName: 'Centro',
    });
    expect(report.orders_closed).toBe(1);
    expect(report.orders_cancelled).toBe(0);
    expect(report.net_sales).toBe(0);
    expect(report.discounts).toBe(26000);
    expect(report.voids_count).toBe(0);
    expect(report.void_items).toEqual([]);
    expect(report.by_method).toEqual([]);
  });

  it('a bill that still owes money is not closed this way', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.pay', 'pos.discount']);
    await commands.discountOrder(order.id, { ...STAFF_MEAL, percent: '90' });
    const err = await commands.closeAtZero(order.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PosError);
    expect((err as PosError).code).toBe('not_free');
  });

  it('a guest paying by QR holds the close: their hold could still capture', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.pay', 'pos.discount']);
    const free = await commands.discountOrder(order.id, STAFF_MEAL);
    const now = Date.parse('2026-12-14T18:01:00Z');
    const paying: Order = {
      ...free,
      events: [
        ...(free.events ?? []),
        {
          id: id(5100),
          kind: 'qr_checkout_started',
          at: new Date(now - 60_000).toISOString(),
          by: LAURA.id,
          device_id: id(5101),
          data: {
            checkout_id: id(5102),
            check_id: free.checks[0]?.id ?? '',
            amount: 34000,
            tip: 0,
            hold_until: new Date(now + 600_000).toISOString(),
          },
        },
      ],
    };
    expect(canCloseAtZero(paying)).toBe(true);
    const actor = { by: LAURA.id, deviceId: id(900), now };
    expect(() => closeAtZero(paying, actor)).toThrow(PosError);
    try {
      closeAtZero(paying, actor);
    } catch (failure: unknown) {
      expect((failure as PosError).code).toBe('zero_close_qr');
      expect(messageOf(failure)).toBe(S.pos.errors.zero_close_qr);
      expect(messageOf(failure)).toContain('cierra la cuenta');
    }
    // once the hold has passed, the bill closes
    expect(closeAtZero(paying, { ...actor, now: now + 700_000 }).status).toBe('closed');
  });

  it('needs a person who may take payments, like Cobrar', async () => {
    const { commands, order } = await tablet(['pos.sell', 'pos.discount']);
    await commands.discountOrder(order.id, STAFF_MEAL);
    const err = await commands.closeAtZero(order.id).catch((e: unknown) => e);
    expect((err as PosError).code).toBe('pay_permission_missing');
  });

  it('an empty bill is never closed at $0.00: it is still cancelled', async () => {
    const { commands } = await tablet(['pos.sell', 'pos.pay', 'pos.discount']);
    const empty = await commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout' },
      { menuItemId: GRINGA.id },
    );
    const nothing = await commands.removeDish(empty.id, empty.lines?.[0]?.id ?? '');
    expect(nothing.totals.total).toBe(0);
    const err = await commands.closeAtZero(empty.id).catch((e: unknown) => e);
    expect((err as PosError).code).toBe('not_free');
    const cancelled = await commands.cancelOrder(empty.id, {
      reasonCode: 'guest_left',
      note: null,
    });
    expect(cancelled.status).toBe('cancelled');
  });
});
