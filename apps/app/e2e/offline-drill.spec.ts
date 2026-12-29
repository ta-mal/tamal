import { type BrowserContext, expect, type Page, test } from './base';
import { typePin } from './helpers';
import {
  add,
  closeShift,
  device,
  type Device,
  type Dish,
  drained,
  dropDishes,
  makeDish,
  newTable,
  offlineChip,
  openShift,
  openTable,
  payCard,
  payExact,
  reconnectOrder,
  sell,
  send,
  serverHolds,
  shiftReport,
  type Table,
  tile,
} from './offline-drill-rig';
import { navigation } from './shell-helpers';

/**
 * The offline drill, tablet half (#177, docs/tamal/offline-drill.md). Two registers (a and b,
 * Beto on both) and the kitchen screen (c, Chuy) sync once, lose the internet, and work a whole
 * service without it: open tables, rounds, Cocina's Listo, a split, cash and card, a void with
 * the manager's PIN, a moved table, two devices on one table, and b's shift closed. Then they come
 * back online one at a time in a random order (`TAMAL_DRILL_ORDER=BCA` replays one), each handing
 * over its outbox before the next. The server must end with every sale exactly once, every rule of
 * contract section 5.1 kept, no flag (none of these conflicts is one the rules flag), the money to
 * the centavo; and the devices must show what the server holds.
 *
 * Prices include IVA. The registers' floats are chosen so each drawer ends on whole $500 bills:
 * a: 506.00 + 174.00 (M1) + 116.00 (M2, check 1) + 204.00 (S) = 1,000.00;
 * b: 384.00 + 116.00 (M5) = 500.00.
 */

const opened: BrowserContext[] = [];
const made: Dish[] = [];

const ticketOf = (page: Page, table: Table) =>
  page.getByTestId('cocina-ticket').filter({ hasText: table.label });

/** Cocina: Listo on every ticket of `table`, and the undo window over so the tap is saved. */
async function ready(page: Page, table: Table): Promise<void> {
  await expect(async () => {
    if ((await ticketOf(page, table).count()) > 0) {
      await ticketOf(page, table)
        .first()
        .getByRole('button', { name: /^Listo/ })
        .click();
    }
    await expect(ticketOf(page, table)).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Deshacer' })).toHaveCount(0, { timeout: 15_000 });
}

test.describe('offline drill: a whole service in airplane mode (#177)', () => {
  test.setTimeout(420_000);
  test.afterEach(async ({ page }) => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
    await dropDishes(page, made.splice(0));
  });

  test('three devices work a service offline and come back in any order: the books match', async ({
    page,
    browser,
    baseURL,
  }) => {
    const taco = await makeDish(page, 'Taco', 5800);
    const plato = await makeDish(page, 'Plato', 11600);
    const agua = await makeDish(page, 'Agua', 3000);
    made.push(taco, plato, agua);
    const t = {
      s: newTable(),
      m1: newTable(),
      m2: newTable(),
      m3: newTable(),
      m4: newTable(),
      m5: newTable(),
    };
    const tables = Object.values(t);
    const a = await device(browser, baseURL, tables, { name: 'Beto', pin: '2222' }, opened);
    const b = await device(browser, baseURL, tables, { name: 'Beto', pin: '2222' }, opened);
    const c = await device(browser, baseURL, tables, { name: 'Chuy', pin: '4444' }, opened);
    const devices: Record<string, Device> = { A: a, B: b, C: c };
    const order = reconnectOrder(Object.keys(devices));
    test.info().annotations.push({ type: 'reconnect order', description: order.join('') });

    // Online: S is opened on a with a taco sent; b and the kitchen get it. Caja is seen once.
    await sell(a.page, t.s, [taco]);
    await expect(tile(b.page, t.s.label)).toContainText('$58.00', { timeout: 30_000 });
    await expect(ticketOf(c.page, t.s)).toHaveCount(1, { timeout: 40_000 });
    for (const register of [a, b]) {
      await navigation(register.page).getByRole('button', { name: 'Caja' }).click();
      await expect(
        register.page.getByRole('heading', { name: 'No hay un turno abierto' }),
      ).toBeVisible();
      await navigation(register.page).getByRole('button', { name: 'Mesas', exact: true }).click();
    }

    // The internet goes.
    for (const each of [a, b, c]) await each.page.context().setOffline(true);
    for (const register of [a, b]) {
      await expect(offlineChip(register.page)).toBeVisible({ timeout: 20_000 });
    }

    // The kitchen marks S's taco ready.
    await ready(c.page, t.s);

    // a: the drawer, M1 paid cash, M2 split by dish (plate in cash, taco by card).
    await openShift(a.page, '506');
    await sell(a.page, t.m1, [plato, taco]);
    await openTable(a.page, t.m1);
    await payExact(a.page);
    await expect(tile(a.page, t.m1.label)).toContainText('Libre');
    await sell(a.page, t.m2, [plato, taco]);
    await openTable(a.page, t.m2);
    await a.page.getByRole('button', { name: 'Dividir cuenta' }).click();
    const split = a.page.getByRole('dialog', { name: 'Dividir cuenta' });
    await split.getByRole('radio', { name: 'Por platillo' }).click();
    await split
      .getByRole('radiogroup', { name: new RegExp(`Cuenta de .*${taco.name}`) })
      .getByRole('radio', { name: 'Cuenta 2' })
      .click();
    await split.getByRole('button', { name: 'Dividir', exact: true }).click();
    const checks = a.page.getByRole('region', { name: 'Cuentas' }).getByRole('listitem');
    await expect(checks).toHaveText([/Cuenta 1 de 2 · \$116\.00/, /Cuenta 2 de 2 · \$58\.00/]);
    await payExact(a.page);
    await a.page
      .getByRole('dialog', { name: 'Cobrado' })
      .getByRole('button', { name: 'Listo' })
      .click();
    await payCard(a.page, null, 'Cobrar $58.00');
    await expect(tile(a.page, t.m2.label)).toContainText('Libre');

    // b: the drawer, M3 with a wrong dish voided on Marisol's PIN and the rest by card with a
    // tip, M4 moved to M5 and paid cash there.
    await openShift(b.page, '384');
    await sell(b.page, t.m3, [taco, agua]);
    await openTable(b.page, t.m3);
    const lines = b.page.getByRole('region', { name: 'Pedido', exact: true });
    await lines.getByRole('button', { name: `Anular ${agua.name}` }).click();
    const voiding = b.page.getByRole('dialog', { name: /^Anular / });
    await voiding.getByRole('radio', { name: 'Se capturó mal' }).click();
    await voiding.getByRole('radio', { name: 'No, no se preparó' }).click();
    await typePin(b.page, '1111');
    await expect(voiding).toHaveCount(0);
    await expect(b.page.getByTestId('order-total')).toHaveText('$58.00');
    await payCard(b.page, '10', 'Cobrar $68.00');
    await sell(b.page, t.m4, [plato]);
    await openTable(b.page, t.m4);
    await b.page.getByRole('button', { name: 'Mover o unir' }).click();
    const move = b.page.getByRole('dialog', { name: /^Mesa / });
    await move.getByRole('button', { name: t.m5.label, exact: true }).click();
    await move.getByRole('button', { name: `Mover a Mesa ${t.m5.label}` }).click();
    await expect(b.page.getByRole('heading', { name: `Mesa ${t.m5.label}` })).toBeVisible();
    await payExact(b.page);
    for (const label of [t.m3.label, t.m4.label, t.m5.label]) {
      await expect(tile(b.page, label)).toContainText('Libre');
    }

    // Both registers add to S without seeing each other: b a drink, a a plate.
    await openTable(b.page, t.s);
    await add(b.page, agua);
    await send(b.page);
    await openTable(a.page, t.s);
    await add(a.page, plato);
    await send(a.page);

    // b closes its shift, still offline: 384.00 + 116.00 in cash.
    await closeShift(b.page, 1, '$500.00');
    for (const register of [a, b]) await expect(offlineChip(register.page)).toBeVisible();

    // Back online, one device at a time, each handing over everything before the next.
    for (const name of order) {
      const each = devices[name];
      if (each === undefined) throw new Error(`No device ${name}.`);
      await each.page.context().setOffline(false);
      if (each === c) {
        await expect
          .poll(
            async () =>
              (await serverHolds(page, [t.s], [])).orders.flatMap((o) =>
                o.events.map((e) => e.kind),
              ),
            { timeout: 60_000 },
          )
          .toContain('kitchen_ready');
      } else {
        await drained(each.page);
      }
    }

    // Everyone sees S whole: the kitchen gets both offline rounds and marks them ready, and a
    // takes the payment in cash, then closes its shift.
    await expect(ticketOf(c.page, t.s)).toHaveCount(2, { timeout: 40_000 });
    await ready(c.page, t.s);
    await expect(tile(b.page, t.s.label)).toContainText('$204.00', { timeout: 30_000 });
    await openTable(a.page, t.s);
    await expect(a.page.getByTestId('order-total')).toHaveText('$204.00', { timeout: 30_000 });
    await payExact(a.page);
    await closeShift(a.page, 2, '$1,000.00');
    await drained(a.page);

    // What the server holds once it has everything.
    const devicesIds = [a.id, b.id];
    await expect
      .poll(
        async () => {
          const held = await serverHolds(page, tables, devicesIds);
          return (
            held.shifts.filter((s) => s.status === 'closed').length +
            held.orders.filter((o) => o.status === 'closed').length
          );
        },
        { timeout: 60_000 },
      )
      .toBe(2 + 5);
    const held = await serverHolds(page, tables, devicesIds);
    const on = (table: Table) => held.orders.filter((o) => o.table_id === table.id);
    const shiftOf = (d: Device) => held.shifts.find((s) => s.device_id === d.id);
    const shiftA = shiftOf(a);
    const shiftB = shiftOf(b);
    if (shiftA === undefined || shiftB === undefined) throw new Error('A shift never arrived.');

    // Every sale exactly once: one order per table, none on the table b moved away from.
    expect(on(t.m4)).toHaveLength(0);
    const want: [Table, string[], number, [string, number, number, string][]][] = [
      [t.s, [agua.name, plato.name, taco.name], 20400, [['cash', 20400, 0, shiftA.id]]],
      [t.m1, [plato.name, taco.name], 17400, [['cash', 17400, 0, shiftA.id]]],
      [
        t.m2,
        [plato.name, taco.name],
        17400,
        [
          ['card', 5800, 0, shiftA.id],
          ['cash', 11600, 0, shiftA.id],
        ],
      ],
      [t.m3, [taco.name], 5800, [['card', 5800, 1000, shiftB.id]]],
      [t.m5, [plato.name], 11600, [['cash', 11600, 0, shiftB.id]]],
    ];
    for (const [table, dishes, total, payments] of want) {
      const orders = on(table);
      expect(orders, table.label).toHaveLength(1);
      const [o] = orders;
      if (o === undefined) continue;
      expect(o.status).toBe('closed');
      // The mock knows only its demo dishes as the catalog (`state.py` `_CONTEXT`), so a dish a
      // test made is `unknown_menu_item` there; the real server reads its own catalog.
      // TODO: #1975 drop this filter once the mock reads its live menu.
      const flags = o.flags.filter((f) => f !== 'unknown_menu_item');
      expect(flags, `${table.label} is not flagged`).toEqual([]);
      const live = o.lines.filter((l) => l.void === null).map((l) => l.name);
      expect(live.sort()).toEqual(dishes);
      const sent = o.lines.every((l) => l.sent_at !== null);
      expect(sent, 'every dish was sent').toBe(true);
      expect(o.totals.total).toBe(total);
      const paid = o.payments
        .filter((p) => p.reversal === null)
        .map((p) => [p.method, p.amount, p.tip, p.shift_id])
        .sort();
      expect(paid).toEqual(payments);
    }
    // The void stayed, and S kept the kitchen's ready and all three rounds.
    const voided = on(t.m3)[0]?.lines.filter((l) => l.void !== null) ?? [];
    expect(voided.map((l) => l.name)).toEqual([agua.name]);
    const sEvents = on(t.s)[0]?.events.map((e) => e.kind) ?? [];
    expect(sEvents).toContain('kitchen_ready');
    expect(sEvents.filter((k) => k === 'sent')).toHaveLength(3);
    // Nothing doubled: every line, payment and event id once.
    for (const kind of ['lines', 'payments', 'events'] as const) {
      const ids = held.orders.flatMap((o) => o[kind].map((x) => x.id));
      expect(new Set(ids).size, `${kind} are each once`).toBe(ids.length);
    }

    // The books, to the centavo: the server's two reports and the drawers.
    for (const [shift, expected] of [
      [shiftA, 100000],
      [shiftB, 50000],
    ] as const) {
      expect(shift.flags).toEqual([]);
      expect(shift.close?.expected_cash).toBe(expected);
      expect(shift.close?.difference).toBe(0);
    }
    const reportA = await shiftReport(page, shiftA.id);
    const reportB = await shiftReport(page, shiftB.id);
    const methods = (r: typeof reportA) =>
      r.by_method.map((m) => [m.method, m.count, m.amount, m.tips]).sort();
    expect([reportA.orders_closed, reportA.net_sales, reportA.tips]).toEqual([3, 55200, 0]);
    expect(methods(reportA)).toEqual([
      ['card', 1, 5800, 0],
      ['cash', 3, 49400, 0],
    ]);
    expect([reportB.orders_closed, reportB.net_sales, reportB.tips]).toEqual([2, 17400, 1000]);
    expect([reportB.voids_count, reportB.voids_amount]).toEqual([1, 3000]);
    expect(methods(reportB)).toEqual([
      ['card', 1, 5800, 1000],
      ['cash', 1, 11600, 0],
    ]);

    // The devices show what the server holds: every table free on both registers, no S ticket
    // left in the kitchen.
    for (const register of [a, b]) {
      for (const table of tables) {
        await expect(tile(register.page, table.label)).toContainText('Libre', { timeout: 30_000 });
      }
    }
    await expect(ticketOf(c.page, t.s)).toHaveCount(0);
  });
});
