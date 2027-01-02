import type { Permission } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { facturaAsked } from './factura';
import { ANA, id, PASTOR, snapshotOf } from './fixtures.testing';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';
import { localWrites } from './writes';

// TM-2325 (proposed, "factura-unica"): "Pide factura" also writes a bare `factura_requested`
// event on the order (no RFC, no email), so every tablet reads "Factura pedida" after one sync.

const NO_PRINTER: PrintDriver = {
  print: () => Promise.resolve({ ok: false, reason: 'no_printer' }),
};
const RFC = 'TACO900101AB1';
const EMAIL = 'guest@taqueria.example';

async function tablet(device: number) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(db, snapshotOf({ open_orders: [], staff: [ANA] }));
  let clock = Date.parse('2026-12-16T18:00:00Z');
  const as = (permissions: Permission[]) =>
    createOrderCommands(
      () => Promise.resolve(db),
      { staffId: ANA.id, deviceId: id(device), folioPrefix: 'D', permissions },
      () => (clock += 1000),
      () => NO_PRINTER,
    );
  return { db, as };
}

const form = { rfc: RFC, email: EMAIL, name: 'Tacos Ejemplo', postalCode: '', taxRegime: '' };

describe('Pide factura tells every tablet, with no personal data on the order', () => {
  it('adds one bare factura_requested event for the check, and none twice', async () => {
    const a = await tablet(900);
    const waiter = a.as(['pos.sell']);
    const open = await waiter.addDish(
      { orderId: null, tableId: null, channel: 'takeout', name: 'Mesa 1' },
      { menuItemId: PASTOR.id, qty: 1 },
    );
    const check = open.checks[0]?.id ?? null;
    await waiter.askFactura({ orderId: open.id, checkId: check, ...form });
    const saved = await readOrder(a.db, open.id);
    const asks = (saved?.events ?? []).filter((e) => e.kind === 'factura_requested');
    expect(asks).toHaveLength(1);
    expect(asks[0]?.data).toEqual({ check_id: check });
    expect(asks[0]?.device_id).toBe(id(900));
    const doc = JSON.stringify(saved);
    expect(doc).not.toContain(RFC);
    expect(doc).not.toContain(EMAIL);
    expect(doc).not.toContain('Tacos Ejemplo');
    const pending = await a.db.query(`SELECT 1 FROM order_pending WHERE order_id = ?`, [open.id]);
    expect(pending).toHaveLength(1); // it goes up with the next push

    // a second ask on this tablet ("Pedir de nuevo") adds no event, yet its request goes up now
    const before = localWrites.getCount();
    await waiter.askFactura({ orderId: open.id, checkId: check, ...form });
    const again = await readOrder(a.db, open.id);
    expect((again?.events ?? []).filter((e) => e.kind === 'factura_requested')).toHaveLength(1);
    expect(localWrites.getCount()).toBeGreaterThan(before); // the push engine is woken
    const rows = await a.db.query(`SELECT 1 FROM factura_request`, []);
    expect(rows).toHaveLength(2);
  });

  it('needs no permission to sell: a cashier or anyone at the tablet may write it down', async () => {
    const a = await tablet(900);
    const open = await a
      .as(['pos.sell'])
      .addDish(
        { orderId: null, tableId: null, channel: 'takeout', name: 'Mesa 2' },
        { menuItemId: PASTOR.id, qty: 1 },
      );
    const check = open.checks[0]?.id ?? null;
    await a.as(['pos.pay']).askFactura({ orderId: open.id, checkId: check, ...form });
    expect(await facturaAsked(a.db, open.id, check)).toBe(true);
  });

  it('a second tablet that synced the order reads it asked, for that check only', async () => {
    const a = await tablet(900);
    const open = await a
      .as(['pos.sell'])
      .addDish(
        { orderId: null, tableId: null, channel: 'takeout', name: 'Mesa 3' },
        { menuItemId: PASTOR.id, qty: 1 },
      );
    const check = open.checks[0]?.id ?? null;
    await a.as(['pos.sell']).askFactura({ orderId: open.id, checkId: check, ...form });
    const synced = await readOrder(a.db, open.id);
    expect(synced).not.toBeNull();
    if (synced === null) return;

    const b = await tablet(901);
    expect(await facturaAsked(b.db, open.id, check)).toBe(false);
    await applySnapshot(b.db, snapshotOf({ open_orders: [synced], staff: [ANA] }));
    expect(await facturaAsked(b.db, open.id, check)).toBe(true);
    expect(await facturaAsked(b.db, open.id, id(999))).toBe(false);
    expect(await facturaAsked(b.db, open.id, null)).toBe(false);
    const rows = await b.db.query(`SELECT 1 FROM factura_request`);
    expect(rows).toHaveLength(0); // tablet B holds none of the guest's data
  });

  it('a whole-order ask leaves check_id out, and another tablet reads it for the order', async () => {
    const a = await tablet(900);
    const open = await a
      .as(['pos.sell'])
      .addDish(
        { orderId: null, tableId: null, channel: 'takeout', name: 'Mesa 4' },
        { menuItemId: PASTOR.id, qty: 1 },
      );
    await a.as(['pos.sell']).askFactura({ orderId: open.id, checkId: null, ...form });
    const synced = await readOrder(a.db, open.id);
    const [asked] = (synced?.events ?? []).filter((e) => e.kind === 'factura_requested');
    expect(asked?.data).toEqual({});
    const b = await tablet(901);
    await applySnapshot(b.db, snapshotOf({ open_orders: synced ? [synced] : [], staff: [ANA] }));
    expect(await facturaAsked(b.db, open.id, null)).toBe(true);
    expect(await facturaAsked(b.db, open.id, open.checks[0]?.id ?? null)).toBe(false);
  });

  it('an order not on this tablet still saves the request', async () => {
    const a = await tablet(900);
    await a.as(['pos.sell']).askFactura({ orderId: id(777), checkId: null, ...form });
    expect(await facturaAsked(a.db, id(777), null)).toBe(true);
  });
});
