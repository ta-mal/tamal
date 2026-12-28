import type { Permission, PosStaff, Station } from '@tamal/api-client';
import { describe, expect, it } from 'vitest';
import { openTestDb } from '../db/drivers/node.testing';
import { migrate } from '../db/schema';
import { toBase64, utf8 } from '../lib/bytes';
import { authorizationMessage, eventAuthorizationMessage, type PinKeys } from '../pin/pinCrypto';
import type { PrintDriver } from '../print/queue';
import { applySnapshot } from './apply';
import { ANA, id, LOCATION_ID, PASTOR, snapshotOf } from './fixtures.testing';
import { nextBatch, readOutbox } from './outbox';
import { createOrderCommands } from './orderStore';
import { readOrder } from './queries';

const BETO: PosStaff = { ...ANA, id: id(302), display_name: 'Beto' };
const COOK: PosStaff = { ...ANA, id: id(303), display_name: 'Cocina', permissions: [] };
const GONE: PosStaff = { ...ANA, id: id(304), display_name: 'Ex', is_active: false };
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
const proofKey = (): PinKeys => ({ proofKey: crypto.getRandomValues(new Uint8Array(32)) });

async function tablet(permissions: Permission[] = ['pos.sell']) {
  const memory = openTestDb();
  const db = Object.create(memory, { persistent: { value: true } }) as typeof memory;
  await migrate(db);
  await applySnapshot(
    db,
    snapshotOf({
      stations: [COCINA],
      menu_items: [TACO],
      staff: [
        ANA,
        BETO,
        COOK,
        GONE,
        { ...ANA, id: MANAGER, role: 'manager', permissions: ['pos.sell', 'pos.void'] },
      ],
      tables: [
        { id: id(401), area_id: id(400), label: '1', version: 1 },
        { id: id(402), area_id: id(400), label: '2', version: 1 },
        { id: id(403), area_id: id(400), label: '3', version: 1 },
      ],
      open_orders: [],
    }),
  );
  let clock = Date.parse('2026-12-13T18:00:00Z');
  const commands = createOrderCommands(
    () => Promise.resolve(db),
    { staffId: ANA.id, deviceId: id(900), folioPrefix: 'A', permissions },
    () => (clock += 1000),
    () => driver,
  );
  const open = (tableId: string) =>
    commands.addDish({ orderId: null, tableId }, { menuItemId: TACO.id, qty: 2 });
  return { db, commands, open };
}

describe('moving a table and changing the waiter (#170)', () => {
  it('moves the order, frees the old table, and queues it to push', async () => {
    const { db, commands, open } = await tablet();
    const order = await open(id(401));
    const moved = await commands.moveTable(order.id, id(403));
    expect((await readOrder(db, order.id))?.table_label).toBe('3');
    expect(moved.events?.at(-1)?.kind).toBe('table_changed');
    const [free] = await db.query(`SELECT id FROM pos_order WHERE table_id = ?`, [id(401)]);
    expect(free).toBeUndefined();
    const [pending] = await db.query(`SELECT rev FROM order_pending WHERE order_id = ?`, [
      order.id,
    ]);
    expect(Number(pending?.rev)).toBeGreaterThan(1);
  });

  it('refuses a table that has an open order: that is a merge', async () => {
    const { commands, open } = await tablet();
    const order = await open(id(401));
    await open(id(402));
    await expect(commands.moveTable(order.id, id(402))).rejects.toMatchObject({
      code: 'table_taken',
    });
    await expect(commands.moveTable(order.id, id(999))).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('refuses without pos.sell', async () => {
    const full = await tablet();
    const order = await full.open(id(401));
    const { commands } = await tablet(['pos.pay']);
    await expect(commands.moveTable(order.id, id(403))).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
    await expect(commands.changeWaiter(order.id, BETO.id)).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
  });

  it('hands the order to a waiter who may sell, never to a cook or a person who left', async () => {
    const { commands, open } = await tablet();
    const order = await open(id(401));
    const handed = await commands.changeWaiter(order.id, BETO.id);
    expect(handed.assigned_to).toBe(BETO.id);
    expect(handed.events?.at(-1)).toMatchObject({ kind: 'waiter_changed', by: ANA.id });
    for (const who of [COOK.id, GONE.id, id(999)]) {
      await expect(commands.changeWaiter(order.id, who)).rejects.toMatchObject({
        code: 'waiter_not_allowed',
      });
    }
  });
});

describe('a bar tab moves to a free table, no PIN (#1693)', () => {
  const barTab = (commands: Awaited<ReturnType<typeof tablet>>['commands']) =>
    commands.addDish(
      { orderId: null, tableId: null, channel: 'takeout', name: 'Don Memo' },
      { menuItemId: TACO.id, qty: 2 },
    );

  it('seats it on the free table, as a table order, and Deshacer takes it back', async () => {
    const { db, commands } = await tablet();
    const tab = await barTab(commands);
    const moved = await commands.moveTable(tab.id, id(403));
    const stored = await readOrder(db, tab.id);
    expect(stored).toMatchObject({ table_id: id(403), channel: 'dine_in', name: 'Don Memo' });
    expect(stored?.lines).toEqual(tab.lines);
    expect(moved.events?.at(-1)).toMatchObject({ kind: 'table_changed', by: ANA.id });
    const back = await commands.leaveTable(tab.id, 'takeout');
    expect(back).toMatchObject({ table_id: null, channel: 'takeout', name: 'Don Memo' });
    expect((await readOrder(db, tab.id))?.table_id).toBeNull();
  });

  it('an open table is still the join: the move refuses it; without pos.sell it refuses', async () => {
    const full = await tablet();
    const tab = await barTab(full.commands);
    await full.open(id(402));
    await expect(full.commands.moveTable(tab.id, id(402))).rejects.toMatchObject({
      code: 'table_taken',
    });
    const { commands } = await tablet(['pos.pay']);
    await expect(commands.moveTable(tab.id, id(403))).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
    await expect(commands.leaveTable(tab.id, 'takeout')).rejects.toMatchObject({
      code: 'sell_permission_missing',
    });
  });
});

describe('merging tables saved on the tablet (#170)', () => {
  it('writes both orders in one save, adjacent in the push queue, with the total of both', async () => {
    const { db, commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    // Both were already waiting, queued at different times: the join queues them as one.
    const [before] = await db.query(
      `SELECT COUNT(DISTINCT queued_at) AS n FROM order_pending WHERE order_id IN (?, ?)`,
      [a.id, b.id],
    );
    expect(Number(before?.n)).toBe(2);
    const joined = await commands.mergeOrders(a.id, b.id);
    const [after] = await db.query(
      `SELECT COUNT(DISTINCT queued_at) AS n FROM order_pending WHERE order_id IN (?, ?)`,
      [a.id, b.id],
    );
    expect(Number(after?.n)).toBe(1);
    expect(joined.totals.total).toBe(a.totals.total + b.totals.total);
    const source = await readOrder(db, a.id);
    expect(source?.merged_into_order_id).toBe(b.id);
    expect(source?.status).toBe('cancelled');
    const [onTable] = await db.query(
      `SELECT id FROM pos_order WHERE status = 'open' AND table_id = ?`,
      [id(401)],
    );
    expect(onTable).toBeUndefined();
    const batch = await nextBatch(db, LOCATION_ID, Date.now());
    expect(batch?.orders.map((o) => o.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('names the tables the joined bill held, so any tablet keeps them occupied (TM-1830)', async () => {
    const { db, commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    const c = await open(id(403));
    await commands.mergeOrders(a.id, b.id);
    // A chained join: the bill that took table 1 in is joined into the one of table 3.
    const chained = await commands.mergeOrders(b.id, c.id);
    const first = (await readOrder(db, b.id))?.events?.find((e) => e.kind === 'merged_in');
    expect(first?.data?.from_table_ids).toEqual([id(401)]);
    const last = chained.events?.find((e) => e.kind === 'merged_in');
    expect(last?.data?.from_table_ids).toEqual([id(402), id(401)]);
    // Each table keeps the instant of its own join: table 1 was taken in first, as the server dates it.
    const at = last?.data?.from_table_at_us as Record<string, number>;
    const firstAt = first?.data?.from_table_at_us as Record<string, number>;
    expect(at[id(401)]).toBe(firstAt[id(401)]);
    expect(at[id(402)]).toBeGreaterThanOrEqual(at[id(401)] ?? Number.POSITIVE_INFINITY);
  });

  it('keeps the older waiting time, so the day-old warning stays (#1014)', async () => {
    const { db, commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    // Three days before the injected clock's start (tablet() begins at 2026-12-13T18:00Z), so it
    // is older than both orders however late the real date is.
    const old = Date.parse('2026-12-10T18:00:00Z');
    await db.batch([
      { sql: `UPDATE order_pending SET queued_at = ? WHERE order_id = ?`, params: [old, b.id] },
    ]);
    await commands.mergeOrders(a.id, b.id);
    const counts = await readOutbox(db, LOCATION_ID);
    expect(counts.oldestQueuedAt).toBe(old);
    const rows = await db.query(
      `SELECT DISTINCT queued_at FROM order_pending WHERE order_id IN (?, ?)`,
      [a.id, b.id],
    );
    expect(rows.map((r) => Number(r.queued_at))).toEqual([old]);
  });

  it('a waiter without pos.void needs a manager for sent dishes; one who may void does not', async () => {
    const waiter = await tablet();
    const a = await waiter.open(id(401));
    const b = await waiter.open(id(402));
    await waiter.commands.sendOrder(a.id);
    await expect(waiter.commands.mergeOrders(a.id, b.id)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    expect((await readOrder(waiter.db, a.id))?.merged_into_order_id).toBeNull();
    const keys = proofKey();
    await waiter.commands.mergeOrders(a.id, b.id, { staffId: MANAGER, keys });
    expect(keys.proofKey.every((x) => x === 0)).toBe(true);
    const voided = (await readOrder(waiter.db, a.id))?.lines?.[0]?.void;
    expect(voided).toMatchObject({ authorized_by: MANAGER, was_prepared: false });
    expect(voided?.authorization_proof).toBeTruthy();

    const boss = await tablet(['pos.sell', 'pos.void']);
    const c = await boss.open(id(401));
    const d = await boss.open(id(402));
    await boss.commands.sendOrder(c.id);
    await boss.commands.mergeOrders(c.id, d.id);
    expect((await readOrder(boss.db, c.id))?.lines?.[0]?.void?.authorized_by).toBeNull();
  });

  it("signs the merge's cancel with the manager's PIN, for the event and cycle it ends (#1093)", async () => {
    const { db, commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    await commands.sendOrder(a.id);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    await commands.mergeOrders(a.id, b.id, { staffId: MANAGER, keys });
    const source = await readOrder(db, a.id);
    const cancelled = source?.events?.find((e) => e.kind === 'cancelled');
    expect(cancelled?.authorized_by).toBe(MANAGER);
    const key = await crypto.subtle.importKey(
      'raw',
      secret,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const message = eventAuthorizationMessage(
      MANAGER,
      id(900),
      cancelled?.id ?? '',
      Date.parse(cancelled?.at ?? ''),
      'cancelled',
      a.id,
      0,
    );
    const proof = toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(message))));
    expect(cancelled?.authorization_proof).toBe(proof);

    // a person who may void signs nothing more: no PIN was asked, none is made
    const boss = await tablet(['pos.sell', 'pos.void']);
    const c = await boss.open(id(401));
    const d = await boss.open(id(402));
    await boss.commands.sendOrder(c.id);
    await boss.commands.mergeOrders(c.id, d.id);
    const own = (await readOrder(boss.db, c.id))?.events?.find((e) => e.kind === 'cancelled');
    expect(own?.authorized_by).toBeNull();
  });

  it("a waiter's merge of a check whose every sent dish was voided earlier asks a manager too (#1096)", async () => {
    const { db, commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    await commands.sendOrder(a.id);
    await commands.voidDish(a.id, a.lines?.[0]?.id ?? '', {
      reasonCode: 'wrong_item',
      note: null,
      wasPrepared: false,
      authorizer: { staffId: MANAGER, keys: proofKey() },
    });
    // The server still sees the voided dish's sent_at: the same question the server asks.
    await expect(commands.mergeOrders(a.id, b.id)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    expect((await readOrder(db, a.id))?.merged_into_order_id ?? null).toBeNull();
    await commands.mergeOrders(a.id, b.id, { staffId: MANAGER, keys: proofKey() });
    const cancelled = (await readOrder(db, a.id))?.events?.find((e) => e.kind === 'cancelled');
    expect(cancelled?.authorized_by).toBe(MANAGER);
    expect(cancelled?.authorization_proof).toBeTruthy();
  });

  it('a check nothing was sent from still joins with no PIN (#1096)', async () => {
    const { commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    await expect(commands.mergeOrders(a.id, b.id)).resolves.toBeTruthy();
  });

  it("a manager's own merge of a reopened check with sent dishes signs the cancel with a PIN (#1096)", async () => {
    const boss = await tablet(['pos.sell', 'pos.void']);
    const a = await boss.open(id(401));
    const b = await boss.open(id(402));
    await boss.commands.sendOrder(a.id);
    const sentOrder = await readOrder(boss.db, a.id);
    await boss.db.batch([
      {
        sql: `UPDATE pos_order SET doc = ? WHERE id = ?`,
        params: [JSON.stringify({ ...sentOrder, reopen_count: 1 }), a.id],
      },
    ]);
    await expect(boss.commands.mergeOrders(a.id, b.id)).rejects.toMatchObject({
      code: 'authorization_needed',
    });
    await boss.commands.mergeOrders(a.id, b.id, { staffId: MANAGER, keys: proofKey() });
    const cancelled = (await readOrder(boss.db, a.id))?.events?.find((e) => e.kind === 'cancelled');
    expect(cancelled).toMatchObject({ authorized_by: MANAGER, data: { cycle: 1 } });
    expect(cancelled?.authorization_proof).toBeTruthy();
  });

  it('gives every sent dish a proof made with the manager key, not with a wiped one', async () => {
    const { db, commands, open } = await tablet();
    const a = await open(id(401));
    const more = await commands.addDish(
      { orderId: a.id, tableId: id(401) },
      { menuItemId: TACO.id, note: 'sin cebolla' },
    );
    const b = await open(id(402));
    await commands.sendOrder(more.id);
    const keys = proofKey();
    const secret = Uint8Array.from(keys.proofKey);
    await commands.mergeOrders(a.id, b.id, { staffId: MANAGER, keys });
    const lines = (await readOrder(db, a.id))?.lines?.filter((l) => l.void != null) ?? [];
    expect(lines.length).toBeGreaterThan(1);
    const key = await crypto.subtle.importKey(
      'raw',
      secret,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    for (const line of lines) {
      const message = authorizationMessage(
        MANAGER,
        id(900),
        'void',
        line.id,
        Date.parse(line.void?.at ?? ''),
      );
      const proof = toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(message))));
      expect(line.void?.authorization_proof).toBe(proof);
    }
  });

  it('refuses a merge into itself or a missing order, and still forgets the key', async () => {
    const { commands, open } = await tablet();
    const a = await open(id(401));
    const b = await open(id(402));
    const keys = proofKey();
    await expect(
      commands.mergeOrders(a.id, a.id, { staffId: MANAGER, keys }),
    ).rejects.toMatchObject({
      code: 'merge_same',
    });
    expect(keys.proofKey.every((x) => x === 0)).toBe(true);
    await expect(commands.mergeOrders(a.id, id(999))).rejects.toMatchObject({ code: 'not_found' });
    expect(b.id).toBeTruthy();
  });
});
