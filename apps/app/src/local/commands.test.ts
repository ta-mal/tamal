import { centavos, decimal } from '@tamal/api-client';
import { totalsMatch } from '@tamal/money';
import { compareInstants, instantOf } from '@tamal/pos-documents';
import { describe, expect, it } from 'vitest';
import {
  id,
  ITEMS,
  liveLines,
  nth,
  LOCATION,
  pullOf,
  readyStore,
  snapshotOf,
  STAFF,
  T0,
  TABLES,
  testStore,
  theOrder,
} from './fixtures.testing';
import { q } from './index';

const [ANA, BETO, MARISOL] = STAFF;
const TACO = id(3, 1);
const GRINGA = id(3, 2);
const AGUA = id(3, 3);
const MAIZ = { optionId: id(5, 1) };
const HARINA = { optionId: id(5, 2) };
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function outboxRows(db: { query: (sql: string) => Promise<unknown[]> }) {
  return db.query(
    `SELECT entity, id, rev, since_ms, changed_ms, error FROM outbox ORDER BY since_ms, id`,
  );
}

describe('opening an order', () => {
  it('makes the ids, the folio, the business date and the first check', async () => {
    const { local, db } = await readyStore();
    const pos = local.actingAs(ANA);
    const order = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[1].id, guests: 3 });

    expect(order.id).toMatch(UUID_V7);
    expect(order).toMatchObject({
      location_id: LOCATION.id,
      folio: 'B-0001',
      business_date: '2026-12-01',
      channel: 'dine_in',
      table_id: TABLES[1].id,
      table_label: 'Mesa 2',
      guests: 3,
      status: 'open',
      opened_by: ANA,
      assigned_to: ANA,
      opened_at: instantOf(T0),
      updated_at: instantOf(T0),
    });
    expect(order.checks).toHaveLength(1);
    expect(order.checks[0]).toMatchObject({ seq: 1, in_split: true, status: 'open' });
    expect(order.events?.map((event) => event.kind)).toEqual(['opened']);
    const device = await local.device.identity();
    expect(order.device_id).toBe(device.deviceId);

    // On the disk, whole, and waiting to be pushed.
    expect(await local.read(q.order(order.id))).toEqual(order);
    expect(await outboxRows(db)).toEqual([
      { entity: 'order', id: order.id, rev: 1, since_ms: T0, changed_ms: T0, error: null },
    ]);
  });

  it('numbers the orders of the device one after another, also after a restart', async () => {
    const { local, db } = await readyStore();
    const pos = local.actingAs(ANA);
    expect((await pos.openOrder({ channel: 'counter' })).folio).toBe('B-0001');
    expect((await pos.openOrder({ channel: 'counter' })).folio).toBe('B-0002');
    const { createLocalStore } = await import('./index');
    const again = createLocalStore({ open: () => Promise.resolve(db) });
    expect((await again.actingAs(ANA).openOrder({ channel: 'takeout' })).folio).toBe('B-0003');
  });

  it('does not use up a folio when the order could not be saved', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    await expect(pos.openOrder({ channel: 'dine_in', tableId: id(2, 99) })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(pos.openOrder({ channel: 'dine_in', guests: 0 })).rejects.toMatchObject({
      code: 'invalid',
    });
    expect((await pos.openOrder({ channel: 'dine_in' })).folio).toBe('B-0001');
  });

  it('gives the business date of the location: before the cutoff it is still yesterday', async () => {
    const { local, clock } = await readyStore();
    clock.now = Date.UTC(2026, 11, 2, 7, 30); // 01:30 in Mexico City, cutoff 05:00
    const order = await local.actingAs(ANA).openOrder({ channel: 'counter' });
    expect(order.business_date).toBe('2026-12-01');
  });

  it('needs a snapshot and a paired device', async () => {
    const empty = testStore();
    await expect(empty.local.actingAs(ANA).openOrder({ channel: 'counter' })).rejects.toMatchObject(
      { code: 'device_not_ready' },
    );
    const unpaired = testStore();
    await unpaired.local.incoming.snapshot(snapshotOf());
    await expect(
      unpaired.local.actingAs(ANA).openOrder({ channel: 'counter' }),
    ).rejects.toMatchObject({ code: 'device_not_ready' });
    expect((await unpaired.local.read(q.outbox())).count).toBe(0);
  });
});

describe('lines', () => {
  it('copies the dish from the menu on the device and computes every amount', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[0].id });
    const order = await pos.addLine(orderId, {
      menuItemId: TACO,
      qty: decimal('2'),
      options: [HARINA, { optionId: id(5, 3) }],
      note: '  bien dorado  ',
      seat: 2,
    });
    const [line] = order.lines ?? [];
    expect(line).toMatchObject({
      menu_item_id: TACO,
      name: 'Taco al pastor',
      unit_price: 2800,
      tax_rate: '0.16',
      qty: '2',
      note: 'bien dorado',
      seat: 2,
      station_id: id(6, 9),
      created_by: ANA,
      check_id: order.checks[0]?.id,
      sent_at: null,
      void: null,
    });
    expect(line?.id).toMatch(UUID_V7);
    expect(line?.modifiers).toEqual([
      { group_id: id(4, 1), option_id: id(5, 2), name: 'Harina', price_delta: 300, qty: 1 },
      { group_id: id(4, 2), option_id: id(5, 3), name: 'Queso', price_delta: 1500, qty: 1 },
    ]);
    // 2 x (28.00 + 3.00 + 15.00) = 92.00, with its IVA inside.
    expect(line?.amounts).toEqual({ gross: 9200, discount: 0, net: 9200, tax: 1269 });
    expect(order.totals).toMatchObject({ total: 9200, tax: 1269, subtotal: 7931, due: 9200 });
    expect(totalsMatch(order)).toBe(true);
  });

  it('refuses a dish without its required modifier, with too many, sold out, or unknown', async () => {
    const { local } = await readyStore(
      snapshotOf({
        menu_items: [...ITEMS.slice(0, 2), { ...nth(ITEMS, 2), is_available: false }],
      }),
    );
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    await expect(pos.addLine(orderId, { menuItemId: TACO })).rejects.toMatchObject({
      code: 'modifiers_required',
    });
    await expect(
      pos.addLine(orderId, { menuItemId: TACO, options: [MAIZ, HARINA] }),
    ).rejects.toMatchObject({ code: 'modifiers_too_many' });
    await expect(
      pos.addLine(orderId, { menuItemId: GRINGA, options: [MAIZ] }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(pos.addLine(orderId, { menuItemId: AGUA })).rejects.toMatchObject({
      code: 'item_unavailable',
    });
    await expect(pos.addLine(orderId, { menuItemId: id(3, 77) })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(pos.addLine(orderId, { menuItemId: GRINGA, qty: decimal('0') })).rejects.toThrow(
      /qty must be above 0/,
    );
    // Nothing of all that was saved.
    expect((await local.read(q.order(orderId)))?.lines).toEqual([]);
  });

  it('keeps the lines in the order every merged document has, whatever the clock does', async () => {
    const { local, clock } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    clock.now = T0 + 5000;
    await pos.addLine(orderId, { menuItemId: AGUA });
    clock.now = T0 + 1000; // the tablet's clock was set back
    await pos.addLine(orderId, { menuItemId: GRINGA });
    clock.now = T0 + 9000;
    const order = await pos.addLine(orderId, { menuItemId: TACO, options: [MAIZ] });
    expect(order.lines?.map((line) => line.name)).toEqual([
      'Gringa',
      'Agua de jamaica',
      'Taco al pastor',
    ]);
    const stored = await local.read(q.order(orderId));
    const times = (stored?.lines ?? []).map((line) => line.created_at);
    expect([...times].sort(compareInstants)).toEqual(times);
  });

  it('voids a line once, and sends lines once', async () => {
    const { local, clock, db } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    await pos.addLine(orderId, { menuItemId: AGUA });
    let order = await pos.addLine(orderId, { menuItemId: GRINGA });
    const [agua, gringa] = order.lines ?? [];
    if (!agua || !gringa) throw new Error('two lines');

    clock.now = T0 + 1000;
    order = await pos.sendLines(orderId);
    expect(order.lines?.map((line) => line.sent_at)).toEqual([
      instantOf(T0 + 1000),
      instantOf(T0 + 1000),
    ]);
    expect(order.events?.at(-1)).toMatchObject({ kind: 'sent', by: ANA });

    clock.now = T0 + 2000;
    const revBefore = await db.query(`SELECT local_rev FROM pos_order`);
    const again = await pos.sendLines(orderId);
    expect(again.lines?.[0]?.sent_at).toBe(instantOf(T0 + 1000));
    // Nothing to send: nothing was written.
    expect(await db.query(`SELECT local_rev FROM pos_order`)).toEqual(revBefore);

    const voidIt = { reasonCode: 'wrong_item', wasPrepared: true, authorizedBy: MARISOL };
    order = await local.actingAs(BETO).voidLine(orderId, agua.id, voidIt);
    expect(order.lines?.[0]?.void).toMatchObject({
      at: instantOf(T0 + 2000),
      by: BETO,
      authorized_by: MARISOL,
      reason_code: 'wrong_item',
      was_prepared: true,
    });
    expect(order.lines?.[0]?.amounts).toEqual({ gross: 3000, discount: 0, net: 0, tax: 0 });
    expect(order.totals.total).toBe(6500);

    clock.now = T0 + 3000;
    const second = await pos.voidLine(orderId, agua.id, {
      reasonCode: 'other',
      wasPrepared: false,
    });
    expect(second.lines?.[0]?.void?.by).toBe(BETO);
    expect(liveLines(second)).toHaveLength(1);
  });

  it('refuses a change to an order that is not open', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    await pos.cancelOrder(orderId, { reasonCode: 'customer_left' });
    await expect(pos.addLine(orderId, { menuItemId: AGUA })).rejects.toMatchObject({
      code: 'order_not_open',
    });
    await expect(pos.addLine(id(9, 9), { menuItemId: AGUA })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('the facts with their own clock', () => {
  it('moves the clock of the fact that changed, and only that one', async () => {
    const { local, clock } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[0].id });
    clock.now = T0 + 1000;
    const moved = await pos.moveToTable(orderId, TABLES[2].id);
    expect(moved).toMatchObject({ table_id: TABLES[2].id, table_label: 'Terraza ñ' });
    expect(moved.changed_at).toMatchObject({
      table: instantOf(T0 + 1000),
      guests: null,
      note: null,
    });
    clock.now = T0 + 2000;
    await pos.setOrderNote(orderId, 'cumpleaños');
    await pos.setGuests(orderId, 6);
    const order = await pos.assignTo(orderId, BETO);
    expect(order.changed_at).toMatchObject({
      table: instantOf(T0 + 1000),
      note: instantOf(T0 + 2000),
      guests: instantOf(T0 + 2000),
      assigned_to: instantOf(T0 + 2000),
    });
    expect(order.updated_at).toBe(instantOf(T0 + 2000));
    expect(order.events?.map((event) => event.kind)).toEqual([
      'opened',
      'table_changed',
      'waiter_changed',
    ]);
  });

  it('never moves a clock backwards: one millisecond after the one it had', async () => {
    const { local, clock } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    clock.now = T0 + 60_000;
    await pos.setOrderNote(orderId, 'primera');
    clock.now = T0; // the clock was set back a minute
    const order = await pos.setOrderNote(orderId, 'segunda');
    expect(order.note).toBe('segunda');
    expect(order.changed_at?.note).toBe(instantOf(T0 + 60_001));
    expect(order.updated_at).toBe(instantOf(T0 + 60_000));
  });

  it('writes blank text as null, and removing a discount moves its clock', async () => {
    const { local, clock } = await readyStore();
    const pos = local.actingAs(MARISOL);
    const { id: orderId } = await pos.openOrder({ channel: 'counter', note: '   ' });
    await pos.addLine(orderId, { menuItemId: GRINGA });
    clock.now = T0 + 1000;
    let order = await pos.setOrderDiscount(orderId, {
      kind: 'percent',
      percent: decimal('10'),
      reasonCode: 'promo',
      note: ' ',
    });
    expect(order.note).toBeNull();
    expect(order.discount).toMatchObject({
      kind: 'percent',
      percent: '10',
      note: null,
      by: MARISOL,
    });
    expect(order.totals).toMatchObject({ total: 5850, discount: 650 });
    clock.now = T0 + 2000;
    order = await pos.setOrderDiscount(orderId, null);
    expect(order.discount).toBeNull();
    expect(order.changed_at?.discount).toBe(instantOf(T0 + 2000));
    expect(order.totals).toMatchObject({ total: 6500, discount: 0 });
  });
});

describe('the split', () => {
  async function threeLines() {
    const store = await readyStore();
    const pos = store.local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'dine_in', tableId: TABLES[0].id });
    await pos.addLine(orderId, { menuItemId: AGUA });
    store.clock.now += 10;
    await pos.addLine(orderId, { menuItemId: GRINGA });
    store.clock.now += 10;
    const order = await pos.addLine(orderId, { menuItemId: AGUA });
    store.clock.now += 1000;
    return { ...store, pos, order };
  }

  it('by item: a new check gets the next number, the lines move with their clock', async () => {
    const { pos, order, clock } = await threeLines();
    const gringa = order.lines?.[1];
    if (!gringa) throw new Error('lines');
    const split = await pos.moveLines(order.id, [gringa.id], { newCheck: { label: 'Paty' } });
    expect(split.split_mode).toBe('by_item');
    expect(split.checks.map((check) => [check.seq, check.label, check.totals.total])).toEqual([
      [1, null, 6000],
      [2, 'Paty', 6500],
    ]);
    const at = instantOf(clock.now);
    expect(split.changed_at?.split).toBe(at);
    expect(split.lines?.[1]).toMatchObject({ check_id: split.checks[1]?.id });
    expect(split.lines?.[1]?.changed_at?.check).toBe(at);
    expect(split.lines?.[0]?.changed_at?.check).toBeNull();
    expect(split.events?.at(-1)?.kind).toBe('split_changed');
    expect(totalsMatch(split)).toBe(true);
  });

  it('in equal parts: the first checks take the leftover centavos', async () => {
    const { pos, order } = await threeLines();
    const split = await pos.splitEqually(order.id, 3);
    expect(split.split_mode).toBe('equal');
    expect(split.totals.total).toBe(12500);
    expect(split.checks.map((check) => [check.seq, check.totals.total, check.equal_part])).toEqual([
      [1, 4167, { part: 1, parts: 3 }],
      [2, 4167, { part: 2, parts: 3 }],
      [3, 4166, { part: 3, parts: 3 }],
    ]);
  });

  it('back to one check: the checks nothing points at leave the order', async () => {
    const { pos, order } = await threeLines();
    await pos.splitEqually(order.id, 3);
    const whole = await pos.unsplit(order.id);
    expect(whole.split_mode).toBe('none');
    expect(whole.checks).toHaveLength(1);
    expect(whole.checks[0]?.totals.total).toBe(12500);
    expect(whole.checks[0]?.equal_part ?? null).toBeNull();
  });

  it('never drops a check that a payment points at', async () => {
    const { local, pos, order } = await threeLines();
    await local.actingAs(BETO).openShift({ openingFloat: centavos(50000) });
    const split = await pos.splitEqually(order.id, 2);
    const second = split.checks[1];
    if (!second) throw new Error('two checks');
    await pos.addPayment(order.id, { checkId: second.id, method: 'card', amount: centavos(6250) });
    await expect(pos.unsplit(order.id)).rejects.toMatchObject({ code: 'check_in_use' });
    expect((await local.read(q.order(order.id)))?.checks).toHaveLength(2);
  });
});

describe('payments and closing', () => {
  async function withShift() {
    const store = await readyStore();
    const cashier = store.local.actingAs(BETO);
    const shift = await cashier.openShift({ openingFloat: centavos(150000) });
    const { id: orderId } = await cashier.openOrder({ channel: 'counter' });
    await cashier.addLine(orderId, { menuItemId: GRINGA });
    store.clock.now += 1000;
    return { ...store, cashier, shift, orderId };
  }

  it('takes cash for a check: the shift of the device, and the change worked out', async () => {
    const { cashier, shift, orderId, db } = await withShift();
    const order = await cashier.addPayment(orderId, {
      method: 'cash',
      amount: centavos(6500),
      tip: centavos(500),
      tendered: centavos(10000),
    });
    expect(order.payments?.[0]).toMatchObject({
      shift_id: shift.id,
      check_id: order.checks[0]?.id,
      method: 'cash',
      amount: 6500,
      tip: 500,
      tendered: 10000,
      change: 3000,
      created_by: BETO,
      reversal: null,
    });
    expect(order.totals).toMatchObject({ paid: 6500, tip: 500, due: 0 });
    expect(order.checks[0]?.status).toBe('paid');
    expect(await db.query(`SELECT shift_id, amount, tip, reversed FROM pos_payment`)).toEqual([
      { shift_id: shift.id, amount: 6500, tip: 500, reversed: 0 },
    ]);
  });

  it('refuses a payment with no open shift, above what is due, or not covered by the cash', async () => {
    const { local, cashier, orderId } = await withShift();
    await expect(
      cashier.addPayment(orderId, { method: 'card', amount: centavos(6501) }),
    ).rejects.toMatchObject({ code: 'amount_over_due' });
    await expect(
      cashier.addPayment(orderId, {
        method: 'cash',
        amount: centavos(6500),
        tendered: centavos(6000),
      }),
    ).rejects.toMatchObject({ code: 'tendered_too_low' });
    expect((await local.read(q.order(orderId)))?.payments).toEqual([]);

    const noShift = await readyStore();
    const waiter = noShift.local.actingAs(ANA);
    const order = await waiter.openOrder({ channel: 'counter' });
    await waiter.addLine(order.id, { menuItemId: AGUA });
    await expect(
      waiter.addPayment(order.id, { method: 'card', amount: centavos(3000) }),
    ).rejects.toMatchObject({ code: 'no_open_shift' });
  });

  it('closes only what owes nothing, reverses a payment once, reopens with a new step', async () => {
    const { local, cashier, orderId, clock } = await withShift();
    await expect(cashier.closeOrder(orderId)).rejects.toMatchObject({ code: 'order_has_due' });
    await cashier.addPayment(orderId, { method: 'card', amount: centavos(6500) });
    clock.now += 1000;
    let order = await cashier.closeOrder(orderId);
    expect(order).toMatchObject({ status: 'closed', closed_at: instantOf(clock.now) });
    expect((await local.read(q.openOrders())).map((each) => each.id)).not.toContain(orderId);

    const manager = local.actingAs(MARISOL);
    clock.now += 1000;
    order = await manager.reopenOrder(orderId, { reasonCode: 'wrong_payment' });
    expect(order).toMatchObject({ status: 'open', reopen_count: 1, closed_at: null });
    expect(order.events?.at(-1)).toMatchObject({ kind: 'reopened', reason_code: 'wrong_payment' });

    const paymentId = order.payments?.[0]?.id ?? '';
    clock.now += 1000;
    order = await manager.reversePayment(orderId, paymentId, { reasonCode: 'wrong_method' });
    const reversedAt = order.payments?.[0]?.reversal?.at;
    expect(order.totals).toMatchObject({ paid: 0, due: 6500 });
    clock.now += 1000;
    order = await manager.reversePayment(orderId, paymentId, { reasonCode: 'again' });
    expect(order.payments?.[0]?.reversal?.at).toBe(reversedAt);

    await expect(manager.cancelOrder(orderId, { reasonCode: 'x' })).resolves.toMatchObject({
      status: 'cancelled',
    });
  });
});

describe('cash shifts and movements', () => {
  it('opens one shift per device, and closes it with the cash the device expects', async () => {
    const { local, clock } = await readyStore();
    const cashier = local.actingAs(BETO);
    const shift = await cashier.openShift({ openingFloat: centavos(150000) });
    expect(shift).toMatchObject({
      status: 'open',
      opening_float: 150000,
      opened_by: BETO,
      business_date: '2026-12-01',
      close: null,
    });
    await expect(cashier.openShift({ openingFloat: centavos(0) })).rejects.toMatchObject({
      code: 'shift_already_open',
    });

    // Two sales in cash (one with a tip), one on a card, one cash payment taken back.
    for (const [method, tip, reversed] of [
      ['cash', 500, false],
      ['cash', 0, false],
      ['card', 1000, false],
      ['cash', 0, true],
    ] as const) {
      const order = await cashier.openOrder({ channel: 'counter' });
      await cashier.addLine(order.id, { menuItemId: GRINGA });
      const paid = await cashier.addPayment(order.id, {
        method,
        amount: centavos(6500),
        tip: centavos(tip),
      });
      if (reversed) {
        await cashier.reversePayment(order.id, paid.payments?.[0]?.id ?? '', {
          reasonCode: 'error',
        });
      }
    }
    const out = await cashier.addCashMovement({
      kind: 'cash_out',
      amount: centavos(35000),
      reasonCode: 'supplies',
      note: 'tortillas',
    });
    await cashier.addCashMovement({
      kind: 'cash_in',
      amount: centavos(2000),
      reasonCode: 'change',
    });
    await cashier.addCashMovement({
      kind: 'withdrawal',
      amount: centavos(50000),
      reasonCode: 'safe',
    });
    // The cash-out was typed with an extra zero: $350.00 should have been $35.00.
    const fix = await cashier.correctCashMovement(out.id, {
      amount: centavos(31500),
      reasonCode: 'typo',
    });
    expect(fix).toMatchObject({ kind: 'correction', corrects_id: out.id, shift_id: shift.id });

    const cash = await local.read(q.shiftCash(shift.id));
    expect(cash).toMatchObject({
      openingFloat: 150000,
      cashPayments: 13500, // 65.00 + 5.00 tip + 65.00
      cashIn: 2000,
      cashOut: 35000,
      withdrawals: 50000,
      corrections: 31500,
      expected: 112000,
      complete: true,
    });
    expect(cash?.movements).toHaveLength(4);

    clock.now += 60_000;
    const closed = await cashier.closeShift(shift.id, {
      counted: [
        { denomination: centavos(50000), count: 2 },
        { denomination: centavos(10000), count: 1 },
        { denomination: centavos(1000), count: 1 },
      ],
      note: 'faltaron diez pesos',
    });
    expect(closed.status).toBe('closed');
    expect(closed.close).toMatchObject({
      at: instantOf(clock.now),
      by: BETO,
      counted_cash: 111000,
      expected_cash: 112000,
      difference: -1000,
      note: 'faltaron diez pesos',
    });
    await expect(cashier.closeShift(shift.id, { countedCash: centavos(1) })).rejects.toMatchObject({
      code: 'shift_closed',
    });
    expect(await local.read(q.deviceShift())).toBeNull();
    await expect(
      cashier.addCashMovement({ kind: 'cash_in', amount: centavos(100), reasonCode: 'x' }),
    ).rejects.toMatchObject({ code: 'no_open_shift' });
  });

  it('says when the device did not see the whole shift', async () => {
    const { local } = await readyStore();
    const cashier = local.actingAs(BETO);
    const mine = await cashier.openShift({ openingFloat: centavos(1000) });
    expect((await local.read(q.shiftCash(mine.id)))?.complete).toBe(true);
    // The cursor was too old: a snapshot again. What happened in between never arrives.
    await local.incoming.snapshot(snapshotOf({ cursor: '80' }));
    expect((await local.read(q.shiftCash(mine.id)))?.complete).toBe(false);
  });
});

describe('every command', () => {
  it('saves the document, its columns and its place in the outbox in one transaction', async () => {
    const { local, db, clock } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    clock.now = T0 + 5000;
    await pos.addLine(orderId, { menuItemId: GRINGA });
    clock.now = T0 + 9000;
    const order = await pos.addLine(orderId, { menuItemId: AGUA });

    const [row] = await db.query(`SELECT status, total, due, local_rev, doc FROM pos_order`);
    expect(row).toMatchObject({ status: 'open', total: 9500, due: 9500, local_rev: 3 });
    expect(JSON.parse(String(row?.doc))).toEqual(order);
    // One row however many changes: the revision moved, the moment of the oldest did not.
    expect(await outboxRows(db)).toEqual([
      { entity: 'order', id: orderId, rev: 3, since_ms: T0, changed_ms: T0 + 9000, error: null },
    ]);
    expect((await local.check()).problems).toEqual([]);
  });

  it('is refused whole when the document changed under it', async () => {
    const { local, db } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    // Something writes to the database without the store's lock, between the read and the save.
    const sneaky = {
      ...db,
      query: async (sql: string, params?: readonly (string | number | null)[]) => {
        const rows = await db.query(sql, params);
        if (sql.includes('FROM menu_item')) {
          await db.batch([{ sql: `UPDATE pos_order SET local_rev = local_rev + 1` }]);
        }
        return rows;
      },
    };
    const { createLocalStore } = await import('./index');
    const racing = createLocalStore({ open: () => Promise.resolve(sneaky) });
    await expect(racing.actingAs(ANA).addLine(orderId, { menuItemId: AGUA })).rejects.toThrow(
      /CHECK/i,
    );
    expect((await local.read(q.order(orderId)))?.lines).toEqual([]);
  });

  it('runs one at a time, in the order they were called, even when not awaited', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    const taps = Array.from({ length: 25 }, (_, n) =>
      pos.addLine(orderId, { menuItemId: n % 2 === 0 ? AGUA : GRINGA }),
    );
    const results = await Promise.all(taps);
    expect(results.map((order) => order.lines?.length)).toEqual(
      Array.from({ length: 25 }, (_, n) => n + 1),
    );
    const order = await theOrder(local, orderId);
    expect(order.lines).toHaveLength(25);
    expect(order.totals.total).toBe(13 * 3000 + 12 * 6500);
  });

  it('a failed command does not stop the next one', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    const bad = pos.addLine(orderId, { menuItemId: id(3, 404) });
    const good = pos.addLine(orderId, { menuItemId: AGUA });
    await expect(bad).rejects.toMatchObject({ code: 'not_found' });
    expect((await good).lines).toHaveLength(1);
  });

  it('keeps a pulled change of the menu from that moment on, not before', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const { id: orderId } = await pos.openOrder({ channel: 'counter' });
    await pos.addLine(orderId, { menuItemId: AGUA });
    const [, , agua] = ITEMS;
    if (!agua) throw new Error('fixtures');
    await local.incoming.pull(
      pullOf('11', { menu_items: { upserts: [{ ...agua, price: centavos(3500), version: 2 }] } }),
    );
    const order = await pos.addLine(orderId, { menuItemId: AGUA });
    // The line already sold keeps its price; the new one has today's.
    expect(order.lines?.map((line) => line.unit_price)).toEqual([3000, 3500]);
  });
});

describe('what happens to a ticket', () => {
  it('is written on its order, in any status, and waits to be pushed like any change', async () => {
    const { local } = await readyStore();
    const pos = local.actingAs(ANA);
    const opened = await pos.openOrder({ channel: 'counter' });
    const withLine = await pos.addLine(opened.id, { menuItemId: AGUA });
    const [line] = withLine.lines ?? [];
    if (!line) throw new Error('one line');
    await pos.cancelOrder(opened.id, { reasonCode: 'mistake' });

    const order = await pos.recordTicket(opened.id, 'print_failed', {
      ticket: 'kitchen',
      stationId: id(6, 9),
      lineIds: [line.id],
      printer: 'Cocina',
      reason: 'paper_out',
    });
    expect(order.events?.at(-1)).toMatchObject({
      kind: 'print_failed',
      by: ANA,
      data: {
        ticket: 'kitchen',
        station_id: id(6, 9),
        line_ids: [line.id],
        printer: 'Cocina',
        reason: 'paper_out',
      },
    });
    await pos.recordTicket(opened.id, 'reprinted', { ticket: 'kitchen', printer: 'Barra' });
    const saved = await local.read(q.order(opened.id));
    expect(saved?.events?.slice(-2).map((event) => event.kind)).toEqual([
      'print_failed',
      'reprinted',
    ]);
    expect(await local.read(q.outbox())).toMatchObject({ waiting: 1 });
    // A line that is not of this order is refused, like in every command.
    await expect(
      pos.recordTicket(opened.id, 'print_failed', { ticket: 'kitchen', lineIds: [id(9, 9)] }),
    ).rejects.toMatchObject({ name: 'PosError' });
  });
});
