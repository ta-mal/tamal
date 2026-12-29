import { expect, type Page, test } from './base';
import { enter, openPay, pairByLink, tapDish } from './helpers';
import { closeOwnShift, openOwnShift } from './own-shift';
import { navigation } from './shell-helpers';

/**
 * #1859 (proposed, recommended default "mas-vendido"; waiter loop r59): Laura, the manager
 * (Marisol, PIN 1111), opens "Ventas de hoy" (1 tap) and reads "Lo más vendido hoy": the server's
 * first five dishes of the business day with their units and money (`GET /v1/reports/sales`,
 * `group_by` `item`, no dates), and "Ver todos" for the rest. Reportes on the tablet says where
 * the full reports will be and opens Ventas de hoy.
 *
 * The shared mock never resets and other workers sell at the same time, so the screen is checked
 * against the answer it was given (read off the network). The test sells one dish of its own on a
 * takeout (no table) and looks for it; its dish and its order are swept by the run's janitor.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const PESOS = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const money = (centavos: number) => PESOS.format(centavos / 100);
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;

interface Row {
  key: string;
  label: string;
  units?: string | null;
  net_sales: number;
}
interface Report {
  rows: Row[];
  total: Row & { dish_refunds?: number | null };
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

const itemsOnServer = async (page: Page): Promise<Report> => {
  const answer = await page.request.get('/v1/reports/sales?group_by=item', { headers: OWNER });
  expect(answer.status()).toBe(200);
  return (await answer.json()) as Report;
};

test.describe('A manager sees today’s best-selling dishes on the tablet (#1859)', () => {
  test('Laura opens Ventas de hoy and reads "Lo más vendido hoy"; Reportes points there', async ({
    page,
  }) => {
    const pozole = unique('Pozole');
    await makeDish(page, pozole, 4500);
    await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    // TM-2050: its cash goes into a drawer of its own, not another test's
    await openOwnShift(page);

    // one Pozole on a takeout, paid in cash, so the day has a dish of this test's own
    await page.locator('.pos-new', { hasText: 'Para llevar' }).click();
    const menu = page.getByRole('region', { name: 'Menú', exact: true });
    await menu.getByRole('searchbox', { name: 'Buscar en el menú' }).fill(pozole);
    await tapDish(menu.getByRole('button', { name: new RegExp(pozole) }));
    await expect(page.getByTestId('order-total')).toHaveText('$45.00');
    await openPay(page, page.getByRole('button', { name: /^Cobrar/ }));
    const pay = page.getByRole('dialog', { name: 'Cobrar' });
    await pay.getByRole('radio', { name: 'Efectivo' }).check();
    await pay.getByLabel('Recibido').fill('45');
    await pay.getByRole('button', { name: 'Cobrar $45.00' }).click();
    await expect(page.getByTestId('closed-notice')).toContainText('Cuenta cerrada');
    await page.getByRole('button', { name: 'Listo' }).click();
    // the tablet pushes the bill: wait until the server counts the dish
    await expect
      .poll(async () => (await itemsOnServer(page)).rows.some((r) => r.label === pozole), {
        timeout: 30_000,
      })
      .toBe(true);

    const itemAnswer = page.waitForResponse(
      (r) => r.url().includes('/v1/reports/sales') && r.url().includes('group_by=item'),
    );
    await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
    const response = await itemAnswer;
    expect(response.status()).toBe(200);
    expect(response.url()).not.toContain('start=');
    const byItem = (await response.json()) as Report;
    await expect(page.getByTestId('today-updated')).toBeVisible(); // settled: the answer is drawn

    await expect(page.getByRole('heading', { name: 'Lo más vendido hoy' })).toBeVisible();
    const top = page.getByTestId('today-top-dishes').locator('li');
    await expect(top).toHaveCount(Math.min(5, byItem.rows.length));
    for (const [i, row] of byItem.rows.slice(0, 5).entries()) {
      await expect(top.nth(i)).toHaveAttribute('data-item-id', row.key);
      await expect(top.nth(i)).toContainText(row.label);
      await expect(top.nth(i)).toContainText(money(row.net_sales));
    }
    const mine = byItem.rows.findIndex((r) => r.label === pozole);
    expect(mine).toBeGreaterThanOrEqual(0);
    let list = page.getByTestId('today-top-dishes');
    if (mine >= 5) {
      await page.getByRole('button', { name: `Ver todos (${String(byItem.rows.length)})` }).click();
      const sheet = page.getByRole('dialog', { name: 'Lo más vendido hoy' });
      await expect(sheet).toBeVisible();
      list = sheet.getByTestId('today-all-dishes');
      await expect(list.locator('li')).toHaveCount(byItem.rows.length);
      const sum = byItem.rows.reduce((s, r) => s + r.net_sales, 0);
      await expect(sheet.getByTestId('today-dishes-sum')).toHaveText(
        `Suma de los platillos: ${money(sum)}`,
      );
    }
    const row = list.locator(`[data-item-id="${byItem.rows[mine]?.key ?? ''}"]`);
    await expect(row).toContainText(pozole);
    await expect(row).toContainText('1 vendido');
    await expect(row).toContainText('$45.00');
    if (mine >= 5) await page.keyboard.press('Escape');

    // Reportes is no dead end on the tablet: it says where, and opens Ventas de hoy in one tap
    await navigation(page).getByRole('button', { name: 'Reportes' }).click();
    await expect(page.getByText('Reportes completos: en Tamal web (próximamente).')).toBeVisible();
    await expect(page.getByText('Esta pantalla todavía no existe.', { exact: false })).toHaveCount(
      0,
    );
    await page.getByRole('button', { name: 'Ver Ventas de hoy' }).click();
    await expect(page.getByRole('heading', { name: 'Lo más vendido hoy' })).toBeVisible();
    // $50.00 float + the $45.00 sale (the change is given back)
    await closeOwnShift(page, { '$50.00': '1', '$20.00': '2', '$5.00': '1' }, '$95.00');
  });

  test('a refresh whose dishes fail shows no older list and closes "Ver todos" for good', async ({
    page,
  }) => {
    // The dishes' answer is the test's own (7 dishes), then a failure, then the 7 again; the
    // hour and waiter answers are the mock's. The screen asks again every minute (fake clock).
    let failing = false;
    await page.route(/\/v1\/reports\/sales\?.*group_by=item/, async (route) => {
      if (failing) {
        await route.fulfill({ status: 500, json: { error: { code: 'internal' } } });
        return;
      }
      const real = await route.fetch();
      const answer = (await real.json()) as Report;
      const rows = Array.from({ length: 7 }, (_, i) => ({
        key: `00000000-0000-4000-8000-00000000000${String(i)}`,
        label: `Platillo ${String(i + 1)}`,
        units: String(7 - i),
        net_sales: (7 - i) * 1000,
        discounts: 0,
        voids_count: 0,
        voids_amount: 0,
      }));
      await route.fulfill({ response: real, json: { ...answer, rows } });
    });
    await page.clock.install();
    await pairByLink(page);
    await enter(page, 'Marisol', '1111');
    await navigation(page).getByRole('button', { name: 'Ventas de hoy' }).click();
    await expect(page.getByTestId('today-updated')).toBeVisible();
    await expect(page.getByTestId('today-top-dishes').locator('li')).toHaveCount(5);
    await page.getByRole('button', { name: 'Ver todos (7)' }).click();
    const sheet = page.getByRole('dialog', { name: 'Lo más vendido hoy' });
    await expect(sheet.getByTestId('today-all-dishes').locator('li')).toHaveCount(7);

    failing = true;
    const failed = page.waitForResponse((r) => r.url().includes('group_by=item'));
    await page.clock.runFor(60_000);
    expect((await failed).status()).toBe(500);
    await expect(page.getByText('No se pudo leer lo más vendido.', { exact: false })).toBeVisible();
    await expect(page.getByTestId('today-top-dishes')).toHaveCount(0);
    await expect(sheet).toHaveCount(0);

    failing = false;
    const back = page.waitForResponse((r) => r.url().includes('group_by=item'));
    await page.clock.runFor(60_000);
    expect((await back).status()).toBe(200);
    await expect(page.getByTestId('today-top-dishes').locator('li')).toHaveCount(5);
    // the list is back, and the sheet stays closed until someone taps "Ver todos" again
    await expect(page.getByRole('button', { name: 'Ver todos (7)' })).toBeVisible();
    await expect(sheet).toHaveCount(0);
  });
});
