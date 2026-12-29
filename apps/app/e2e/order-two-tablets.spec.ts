import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, leaveOrder, openPay, pairByLink, tapDish } from './helpers';
import { closeOwnShift, openOwnShift } from './own-shift';

/**
 * Two tablets on one table (#1128). A restaurant has several tablets: what each adds to the
 * table's order reaches the server and the other tablet, the order keeps its number, a paid
 * order stays paid, and the tablets end showing the same thing (contract section 5.1). The mock
 * is shared and never reset, so the two tablets share a table that exists only for this test.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const LOCATION = '705e8e51-376b-5785-adbb-405eff4e2a22';
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Shared {
  id: string;
  label: string;
}

/** A Salón table only this test's tablets have: each snapshot of theirs gets it, with one id. */
async function shareTable(context: BrowserContext, own: Shared): Promise<void> {
  await context.addInitScript((t) => {
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!new URL(url, window.location.href).pathname.endsWith('/v1/pos/snapshot')) {
        return response;
      }
      if (!response.ok) return response;
      const body = (await response.clone().json()) as {
        areas: { id: string }[];
        tables: Record<string, unknown>[];
      };
      const [area] = body.areas;
      if (area === undefined) return response;
      body.tables.push({
        id: t.id,
        area_id: area.id,
        label: t.label,
        seats: 4,
        sort_order: 1000,
        is_active: true,
        version: 1,
      });
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, own);
}

async function makeDish(page: Page, name: string, price: number): Promise<void> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price },
  });
  expect(made.ok()).toBe(true);
}

const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });

async function add(page: Page, dish: string): Promise<void> {
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
}

interface ServerOrder {
  id: string;
  folio: string;
  status: string;
  guests: number | null;
  table_id: string | null;
  lines: { name: string; qty: string; void: unknown }[];
  payments: { amount: number }[];
  events: { kind: string }[];
  totals: { total: number };
}

/**
 * Every order the server holds on `table`, read the way a tablet reads changes: page after
 * page until `has_more` ends. The mock is shared and never reset, so by the time this test runs
 * the other specs have made far more than one page of changes (menu items and orders); reading
 * only the first page found none of this test's orders.
 */
async function serverOrders(page: Page, table: string): Promise<ServerOrder[]> {
  const found: ServerOrder[] = [];
  let cursor = '0';
  for (let pages = 0; pages < 1000; pages += 1) {
    const answer = await page.request.get(
      `/v1/pos/sync/pull?location_id=${LOCATION}&cursor=${cursor}&limit=500`,
    );
    const body = (await answer.json()) as {
      changes: { orders: ServerOrder[] };
      cursor: string;
      has_more: boolean;
    };
    found.push(...body.changes.orders.filter((o) => o.table_id === table));
    if (!body.has_more) return found;
    cursor = body.cursor;
  }
  throw new Error('The mock never ended its pages.');
}

/** What the server holds on the table, in a few words a failing test prints. */
async function serverSays(page: Page, table: string): Promise<string> {
  return (await serverOrders(page, table))
    .map(
      (o) =>
        `${o.status} g${o.guests ?? '-'} $${o.totals.total / 100} [${o.lines
          .filter((l) => !l.void)
          .map((l) => `${l.qty}x${l.name.split(' ')[0]}`)
          .join(',')}] paid ${o.payments.reduce((s, p) => s + p.amount, 0) / 100}`,
    )
    .join(' | ');
}

/** The tablets this test paired: each is a browser context of its own, closed after the test. */
const opened: BrowserContext[] = [];

/** A tablet of its own (a new device), on the lock screen, signed in as `who`. */
async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  own: Shared,
  who: { name: string; pin: string },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
  });
  opened.push(context);
  await shareTable(context, own);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  await expect(tile(page, own.label)).toBeVisible();
  return page;
}

/** Closes the cashier's own drawer: the $50.00 float + the $75.00 sale (the change is given back). */
const closeDrawer = (cashier: Page) =>
  closeOwnShift(cashier, { '$100.00': '1', '$20.00': '1', '$5.00': '1' }, '$125.00');

test.describe('two tablets on one table (#1128)', () => {
  test.setTimeout(120_000);
  test.afterEach(async () => {
    await Promise.all(opened.splice(0).map((context) => context.close()));
  });

  test('one tablet: the order reaches the server as it was made', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [taco, cola] = [unique('Taco'), unique('Cola')];
    await makeDish(page, taco, 7500);
    await makeDish(page, cola, 3000);
    const a = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    await tile(a, own.label).click();
    await a.getByRole('button', { name: '3 personas' }).click();
    await add(a, taco);
    await add(a, cola);
    await add(a, cola);
    await expect(a.getByTestId('order-total')).toHaveText('$135.00');
    await expect
      .poll(() => serverSays(a, own.id), { timeout: 20_000 })
      .toMatch(/^open g3 \$135 \[.*\] paid 0$/);
    await leaveOrder(a);
    // The floor keeps the table open for 30 s of pulls.
    for (let i = 0; i < 6; i += 1) {
      await expect(tile(a, own.label)).not.toContainText('Libre');
      await a.waitForTimeout(5000);
    }
    expect(await serverSays(a, own.id)).toMatch(/^open g3 \$135 \[.*\] paid 0$/);
  });

  test('two tablets add to one order in both orders of arrival; nothing is lost', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [taco, gringa, cola, flan] = [
      unique('Taco'),
      unique('Gringa'),
      unique('Cola'),
      unique('Flan'),
    ];
    await makeDish(page, taco, 7500);
    await makeDish(page, gringa, 7500);
    await makeDish(page, cola, 3000);
    await makeDish(page, flan, 4000);
    const a = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    const b = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });

    await tile(a, own.label).click();
    await a.getByRole('button', { name: '3 personas' }).click();
    await add(a, taco);
    await expect.poll(() => serverSays(a, own.id), { timeout: 20_000 }).toMatch(/^open g3 \$75 /);
    const [first] = await serverOrders(a, own.id);
    // B sees the table taken, opens the same order and adds while offline; A adds meanwhile.
    await expect(tile(b, own.label)).toContainText('$75.00', { timeout: 20_000 });
    await tile(b, own.label).click();
    await expect(b.getByTestId('order-total')).toHaveText('$75.00');
    await b.context().setOffline(true);
    await add(b, gringa);
    await add(a, cola);
    await expect.poll(() => serverSays(a, own.id), { timeout: 20_000 }).toMatch(/^open g3 \$105 /);
    await b.context().setOffline(false);
    await expect.poll(() => serverSays(a, own.id), { timeout: 30_000 }).toMatch(/^open g3 \$180 /);
    // Now the other way round: A offline adds, B adds and arrives first.
    await a.context().setOffline(true);
    await add(a, flan);
    await add(b, cola);
    await expect.poll(() => serverSays(a, own.id), { timeout: 20_000 }).toMatch(/^open g3 \$210 /);
    await a.context().setOffline(false);
    await expect.poll(() => serverSays(a, own.id), { timeout: 30_000 }).toMatch(/^open g3 \$250 /);
    const orders = await serverOrders(a, own.id);
    expect(orders.map((o) => [o.id, o.folio])).toEqual([[first?.id, first?.folio]]);
    await expect(a.getByTestId('order-total')).toHaveText('$250.00', { timeout: 20_000 });
    await expect(b.getByTestId('order-total')).toHaveText('$250.00', { timeout: 20_000 });
  });

  test('a cashier pays while another tablet, offline, cancels: it stays paid', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const [taco, cola] = [unique('Taco'), unique('Cola')];
    await makeDish(page, taco, 7500);
    await makeDish(page, cola, 3000);
    const cashier = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await openOwnShift(cashier); // TM-2050: its cash goes into its own drawer, not another test's
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });

    await tile(waiter, own.label).click();
    await waiter.getByRole('button', { name: '3 personas' }).click();
    await add(waiter, taco);
    await expect
      .poll(() => serverSays(waiter, own.id), { timeout: 20_000 })
      .toMatch(/^open g3 \$75 /);
    await expect(tile(cashier, own.label)).toContainText('$75.00', { timeout: 20_000 });

    // The waiter's tablet goes offline and cancels "opened by mistake" (nothing sent or paid).
    await waiter.context().setOffline(true);
    await waiter.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await waiter.getByRole('button', { name: 'Sí, cancelar la cuenta' }).click();

    // The cashier charges it meanwhile.
    await tile(cashier, own.label).click();
    await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
    const pay = cashier.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $75.00' }).click();
    await expect(cashier.getByTestId('change-due')).toHaveText('Da de cambio $25.00');
    await cashier.getByRole('button', { name: 'Listo' }).click();
    await expect
      .poll(() => serverSays(cashier, own.id), { timeout: 20_000 })
      .toMatch(/^closed .* paid 75$/);

    // The waiter comes back online: the sale happened, closed beats cancelled (5.1 rule 3).
    await waiter.context().setOffline(false);
    await expect
      .poll(
        async () =>
          (await serverOrders(cashier, own.id)).flatMap((o) => o.events.map((e) => e.kind)),
        { timeout: 30_000 },
      )
      .toContain('cancelled');
    expect(await serverSays(cashier, own.id)).toMatch(/^closed g3 \$75 \[.*\] paid 75$/);
    for (const t of [cashier, waiter]) {
      await expect(tile(t, own.label)).toContainText('Libre', { timeout: 20_000 });
    }
    for (let i = 0; i < 4; i += 1) {
      await cashier.waitForTimeout(5000);
      await expect(tile(cashier, own.label)).toContainText('Libre');
    }
    await closeDrawer(cashier);
  });

  test('the cancel reaches the server first, then an offline cashier’s payment: it stays paid', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const taco = unique('Taco');
    await makeDish(page, taco, 7500);
    const cashier = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await openOwnShift(cashier);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    await tile(waiter, own.label).click();
    await waiter.getByRole('button', { name: '3 personas' }).click();
    await add(waiter, taco);
    await expect(tile(cashier, own.label)).toContainText('$75.00', { timeout: 20_000 });
    await tile(cashier, own.label).click();
    await cashier.context().setOffline(true);

    await waiter.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await waiter.getByRole('button', { name: 'Sí, cancelar la cuenta' }).click();
    await expect
      .poll(() => serverSays(waiter, own.id), { timeout: 20_000 })
      .toMatch(/^cancelled .* paid 0$/);

    await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
    const pay = cashier.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('100');
    await pay.getByRole('button', { name: 'Cobrar $75.00' }).click();
    await expect(cashier.getByTestId('change-due')).toHaveText('Da de cambio $25.00');
    await cashier.getByRole('button', { name: 'Listo' }).click();
    await cashier.context().setOffline(false);
    await expect
      .poll(() => serverSays(cashier, own.id), { timeout: 30_000 })
      .toMatch(/^closed g3 \$75 \[.*\] paid 75$/);
    for (const t of [cashier, waiter]) {
      await expect(tile(t, own.label)).toContainText('Libre', { timeout: 20_000 });
    }
    await closeDrawer(cashier);
  });

  test('another tablet cancels the order under an open pay sheet: the cashier is told', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const taco = unique('Taco');
    await makeDish(page, taco, 7500);
    const cashier = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    await tile(waiter, own.label).click();
    await waiter.getByRole('button', { name: '3 personas' }).click();
    await add(waiter, taco);
    await expect(tile(cashier, own.label)).toContainText('$75.00', { timeout: 20_000 });
    await tile(cashier, own.label).click();
    await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
    const pay = cashier.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByLabel('Recibido').fill('100');
    await waiter.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await waiter.getByRole('button', { name: 'Sí, cancelar la cuenta' }).click();
    await expect
      .poll(() => serverSays(waiter, own.id), { timeout: 20_000 })
      .toMatch(/^cancelled .* paid 0$/);
    // The cashier's next pull brings the cancel: the sheet goes and the screen says why, so no
    // cash is taken for a sale that is not recorded. Before #1128 the screen went blank.
    const alert = cashier
      .getByRole('alert')
      .filter({ hasText: 'Esta cuenta se cerró en otra tablet' });
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(alert).toContainText(
      'Aquí no se cobró nada. La cancelaron o la juntaron con otra mesa: revisa las mesas antes de cobrar.',
    );
    await expect(pay).toHaveCount(0);
    await alert.getByRole('button', { name: 'Volver a las mesas' }).click();
    await expect(tile(cashier, own.label)).toContainText('Libre');
    expect(await serverSays(cashier, own.id)).toMatch(/^cancelled .* paid 0$/);
  });

  test('another tablet cancels an order the cashier part-paid offline: money was taken, the cashier is told (#1142)', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const taco = unique('Taco');
    await makeDish(page, taco, 7500);
    const cashier = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await openOwnShift(cashier);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    await tile(waiter, own.label).click();
    await waiter.getByRole('button', { name: '3 personas' }).click();
    await add(waiter, taco);
    await expect(tile(cashier, own.label)).toContainText('$75.00', { timeout: 20_000 });
    await tile(cashier, own.label).click();
    await cashier.context().setOffline(true);
    await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
    const pay = cashier.getByRole('dialog', { name: 'Cobrar' });

    // The waiter's cancel reaches the server while the cashier cannot hear it.
    await waiter.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await waiter.getByRole('button', { name: 'Sí, cancelar la cuenta' }).click();
    await expect
      .poll(() => serverSays(waiter, own.id), { timeout: 20_000 })
      .toMatch(/^cancelled .* paid 0$/);

    await pay.getByLabel('Monto a cobrar').fill('30');
    await pay.getByLabel('Recibido').fill('30');
    await pay.getByRole('button', { name: 'Cobrar $30.00' }).click();
    await expect(cashier.getByTestId('pay-left')).toHaveText('Falta cobrar $45.00');
    await cashier.context().setOffline(false);

    // The pull brings the cancelled order with the payment: the sheet goes and the screen says
    // money was taken. Before #1142 the pay sheet stayed open over it with no message.
    const alert = cashier
      .getByRole('alert')
      .filter({ hasText: 'Cuenta cancelada, pero con un cobro' });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(alert).toContainText(
      'Se cobraron $30.00 y el cobro sigue registrado. No cobres más.',
    );
    await expect(alert).not.toContainText('no se cobró nada');
    await expect(pay).toHaveCount(0);
    expect(await serverSays(cashier, own.id)).toMatch(/^cancelled .* paid 30$/);
    // $50.00 float + the $30.00 taken on the cancelled order
    await closeOwnShift(cashier, { '$50.00': '1', '$20.00': '1', '$10.00': '1' }, '$80.00');
  });

  test('the cashier on the order screen with no pay sheet is told money was taken on a cancelled order (#1158)', async ({
    page,
    browser,
    baseURL,
  }) => {
    const own = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
    const taco = unique('Taco');
    await makeDish(page, taco, 7500);
    const cashier = await tablet(browser, baseURL, own, { name: 'Beto', pin: '2222' });
    await openOwnShift(cashier);
    const waiter = await tablet(browser, baseURL, own, { name: 'Ana', pin: '3333' });
    await tile(waiter, own.label).click();
    await waiter.getByRole('button', { name: '3 personas' }).click();
    await add(waiter, taco);
    await expect(tile(cashier, own.label)).toContainText('$75.00', { timeout: 20_000 });
    await tile(cashier, own.label).click();
    await cashier.context().setOffline(true);
    await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
    const pay = cashier.getByRole('dialog', { name: 'Cobrar' });

    await waiter.getByRole('button', { name: 'Cancelar cuenta' }).click();
    await waiter.getByRole('button', { name: 'Sí, cancelar la cuenta' }).click();
    await expect
      .poll(() => serverSays(waiter, own.id), { timeout: 20_000 })
      .toMatch(/^cancelled .* paid 0$/);

    await pay.getByLabel('Monto a cobrar').fill('30');
    await pay.getByLabel('Recibido').fill('30');
    await pay.getByRole('button', { name: 'Cobrar $30.00' }).click();
    await expect(cashier.getByTestId('pay-left')).toHaveText('Falta cobrar $45.00');
    // The cashier shuts the sheet: the order screen is up with no pay sheet open.
    await cashier.getByRole('dialog').getByRole('button', { name: 'Listo' }).click();
    await expect(cashier.getByRole('dialog')).toHaveCount(0);
    await cashier.context().setOffline(false);

    // The pull brings the cancelled order with the payment. Before #1158 this screen said only
    // "Este pedido ya no está abierto", with no word that money was taken.
    const alert = cashier
      .getByRole('alert')
      .filter({ hasText: 'Cuenta cancelada, pero con un cobro' });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(alert).toContainText(
      'Se cobraron $30.00 y el cobro sigue registrado. No cobres más.',
    );
    await expect(cashier.getByText('Este pedido ya no está abierto')).toHaveCount(0);
    await alert.getByRole('button', { name: 'Volver a las mesas' }).click();
    expect(await serverSays(cashier, own.id)).toMatch(/^cancelled .* paid 30$/);
    // $50.00 float + the $30.00 taken on the cancelled order
    await closeOwnShift(cashier, { '$50.00': '1', '$20.00': '1', '$10.00': '1' }, '$80.00');
  });
});
