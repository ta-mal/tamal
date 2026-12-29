import { randomUUID } from 'node:crypto';
import { type Browser, type BrowserContext, expect, type Page, test } from './base';
import { enter, leaveOrder, openPay, pairByLink, tapDish } from './helpers';

/**
 * #1996 (waiter loop r99): a table with a partial payment joins another table from its own sheet.
 * Mesa 4 has $215.00 with $100.00 paid; Mesa 5 (another tablet's) has $90.00. From Mesa 4:
 * "Mover o unir", "Unir cuentas", Mesa 5, "Unir con Mesa 5". The bill with the payment stays, so
 * no payment moves: Mesa 4 holds $305.00, $100.00 paid, $205.00 to collect, and the other tablet
 * reads the same. The mock is shared: both tables exist only for this test, on both tablets, and
 * the bill is paid at the end so nothing is left open.
 */

interface Shared {
  id: string;
  label: string;
}

const OWNER = { Authorization: 'Bearer mock-owner' };
const SIZE = { width: 1024, height: 768 };
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: /^Mesa / });
const tile = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });

/** Both tables on the tablet's floor, as the snapshot gave them. */
async function shareTables(context: BrowserContext, tables: Shared[]): Promise<void> {
  await context.addInitScript((own) => {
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
      for (const t of own) {
        body.tables.push({
          id: t.id,
          area_id: area.id,
          label: t.label,
          seats: 4,
          sort_order: 1000,
          is_active: true,
          version: 1,
        });
      }
      return new Response(JSON.stringify(body), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    };
  }, tables);
}

const opened: BrowserContext[] = [];

async function tablet(
  browser: Browser,
  baseURL: string | undefined,
  tables: Shared[],
  who: { name: string; pin: string },
): Promise<Page> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'es-MX',
    viewport: SIZE,
  });
  opened.push(context);
  await shareTables(context, tables);
  const page = await context.newPage();
  await pairByLink(page);
  await enter(page, who.name, who.pin);
  for (const t of tables) await expect(tile(page, t.label)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** A dish of this test's own; its id goes in `made` so the test deletes it when it ends. */
async function makeDish(page: Page, price: number, made: string[]): Promise<string> {
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [category] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (category === undefined) throw new Error('The demo menu has no categories.');
  const name = `Plato ${Math.random().toString(36).slice(2, 7)}`;
  const answer = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: category.id, price, modifier_group_ids: [] },
  });
  expect(answer.ok()).toBe(true);
  made.push(((await answer.json()) as { id: string }).id);
  return name;
}

async function sell(page: Page, label: string, dish: string): Promise<void> {
  await tile(page, label).click();
  await expect(page.getByRole('heading', { name: `Mesa ${label}` })).toBeVisible();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(dish);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(dish) }));
  await expect(page.getByTestId('order-total')).not.toHaveText('$0.00');
}

/** The bill of `four` on this tablet: joined with `five`, $305.00, $100.00 paid, $205.00 left. */
async function expectJoined(page: Page, four: string, five: string): Promise<void> {
  await expect(tile(page, five)).toContainText(`Unida a Mesa ${four}`, { timeout: 30_000 });
  await expect(tile(page, four)).toContainText(`Mesa ${four} + ${five}`);
  await tile(page, four).click();
  await expect(page.getByRole('heading', { name: `Mesa ${four}` })).toBeVisible();
  await expect(page.getByTestId('order-total')).toHaveText('$305.00');
  await expect(page.getByTestId('order-paid')).toContainText('$100.00');
  await expect(page.getByTestId('order-due')).toHaveText('$205.00');
}

test.afterEach(async () => {
  await Promise.all(opened.splice(0).map((context) => context.close()));
});

test('a table with a partial payment joins another from its own sheet; both tablets agree (#1996)', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const four = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
  const five = { id: randomUUID(), label: `M${Math.random().toString(36).slice(2, 7)}` };
  const made: string[] = [];
  try {
    await joinAndAgree(page, browser, baseURL, four, five, made);
  } finally {
    // The mock is shared: the dishes this test added go with it. A bill a failed run leaves
    // open is on this test's own tables, and the run's janitor cancels it (`menu-reporter.ts`).
    for (const id of made) {
      await page.request.delete(`/v1/menu/items/${id}`, { headers: OWNER });
    }
  }
});

async function joinAndAgree(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
  four: Shared,
  five: Shared,
  made: string[],
): Promise<void> {
  const [big, small] = [await makeDish(page, 21500, made), await makeDish(page, 9000, made)];
  const cashier = await tablet(browser, baseURL, [four, five], { name: 'Beto', pin: '2222' });
  const waiter = await tablet(browser, baseURL, [four, five], { name: 'Ana', pin: '3333' });

  // Mesa 5 on the waiter's tablet: $90.00.
  await sell(waiter, five.label, small);
  await expect(waiter.getByTestId('order-total')).toHaveText('$90.00');
  await leaveOrder(waiter);

  // Mesa 4 on the cashier's tablet: $215.00, $100.00 paid by card.
  await sell(cashier, four.label, big);
  await expect(cashier.getByTestId('order-total')).toHaveText('$215.00');
  await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
  const pay = cashier.getByRole('dialog', { name: 'Cobrar' });
  await pay.getByRole('button', { name: 'Otro monto' }).click();
  await pay.getByLabel('Monto a cobrar').fill('100');
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByRole('button', { name: 'Cobrar $100.00' }).click();
  await expect(cashier.getByTestId('pay-left')).toHaveText('Falta cobrar $115.00');
  await cashier.getByRole('dialog').getByRole('button', { name: 'Listo' }).click();
  await expect(cashier.getByTestId('order-due')).toHaveText('$115.00');

  // The waiter's Mesa 5 has reached the cashier's tablet: the join can pick it.
  await cashier.getByRole('button', { name: 'Mover o unir' }).click(); // tap 1
  await sheet(cashier).getByRole('button', { name: 'Unir cuentas' }).click(); // tap 2
  await expect(sheet(cashier)).not.toContainText('gerente');
  await expect(sheet(cashier)).toContainText('Esta cuenta ya tiene cobros y se queda');
  const chip = sheet(cashier).locator('[data-order-id]', { hasText: `Mesa ${five.label}` });
  await expect(chip).toBeEnabled({ timeout: 30_000 });
  await expect(chip).toContainText('$90.00');
  const confirm = sheet(cashier).getByRole('button', { name: `Unir con Mesa ${five.label}` });
  if (!(await confirm.isVisible())) await chip.click(); // tap 3 (other tests' bills may be listed)
  await confirm.click(); // tap 4: nothing was sent from Mesa 5, so no PIN
  await expect(sheet(cashier)).toHaveCount(0);

  // The bill with the payment stayed, on screen, with Mesa 5's dish and the money to the centavo.
  await expect(cashier.getByRole('heading', { name: `Mesa ${four.label}` })).toBeVisible();
  await expect(cashier.getByTestId('order-total')).toHaveText('$305.00');
  await expect(cashier.getByTestId('order-paid')).toContainText('$100.00');
  await expect(cashier.getByTestId('order-due')).toHaveText('$205.00');
  await leaveOrder(cashier);

  // Both tablets end the same.
  await expectJoined(cashier, four.label, five.label);
  await expectJoined(waiter, four.label, five.label);
  await leaveOrder(waiter);

  // The rest is collected: the bill closes and both tables are free on both tablets.
  await openPay(cashier, cashier.getByRole('button', { name: /^Cobrar/ }));
  await pay.getByRole('radio', { name: 'Tarjeta' }).check();
  await pay.getByRole('button', { name: 'Cobrar $205.00' }).click();
  await expect(cashier.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
  await cashier.getByRole('button', { name: 'Listo' }).click();
  for (const each of [cashier, waiter]) {
    await expect(tile(each, four.label)).toContainText('Libre', { timeout: 30_000 });
    await expect(tile(each, five.label)).toContainText('Libre', { timeout: 30_000 });
  }
}
