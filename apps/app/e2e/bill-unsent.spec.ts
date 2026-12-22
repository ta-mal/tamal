import { expect, type Page, test } from '@playwright/test';
import { enter, giveOwnTable, keepSalesOnTablet, pairByLink, tapDish } from './helpers';

/**
 * #1214: Cuenta with dishes nobody sent asks once, as Cobrar does (#1194): "Enviar y ver cuenta"
 * is the main button, "Ver cuenta sin enviar" the second. The bill on screen marks each unsent
 * dish and its total includes it. With nothing unsent Cuenta opens the bill at once. Against the
 * shared mock: every dish and test has its own names and table.
 */

const OWNER = { Authorization: 'Bearer mock-owner' };
const unique = (base: string) => `${base} ${Math.random().toString(36).slice(2, 7)}`;
const table = (page: Page, label: string) =>
  page.locator('.pos-table', {
    has: page.locator('.pos-table-label', { hasText: new RegExp(`(^|\\s)${label}$`) }),
  });
const bill = (page: Page) => page.getByRole('dialog', { name: 'Cuenta', exact: true });
const question = (page: Page) => page.getByRole('dialog', { name: 'Hay 1 platillo sin enviar' });
const ticket = (page: Page) => page.getByRole('region', { name: 'Pedido', exact: true });
const menu = (page: Page) => page.getByRole('region', { name: 'Menú', exact: true });
const cuenta = (page: Page) => ticket(page).getByRole('button', { name: 'Cuenta', exact: true });

async function plugPrinter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { tamalPrinter: unknown }).tamalPrinter = {
      print: () => Promise.resolve({ ok: true }),
    };
  });
}

/** A tablet on its own table with one $210.00 dish added and not sent. */
async function unsentOrder(page: Page, printer: boolean): Promise<void> {
  const label = await giveOwnTable(page);
  const name = unique('Costilla');
  const categories = await page.request.get('/v1/menu/categories', { headers: OWNER });
  const [first] = ((await categories.json()) as { items: { id: string }[] }).items;
  if (first === undefined) throw new Error('The demo menu has no categories.');
  const made = await page.request.post('/v1/menu/items', {
    headers: OWNER,
    data: { name, category_id: first.id, price: 21000 },
  });
  expect(made.ok()).toBe(true);
  if (printer) await plugPrinter(page);
  await keepSalesOnTablet(page);
  await pairByLink(page);
  await enter(page, 'Beto', '2222');
  await table(page, label).click();
  await menu(page).getByRole('searchbox', { name: 'Buscar en el menú' }).fill(name);
  await tapDish(menu(page).getByRole('button', { name: new RegExp(name) }));
  await expect(page.getByTestId('order-total')).toHaveText('$210.00');
}

test.describe('Cuenta with dishes unsent (#1214)', () => {
  test('"Ver cuenta sin enviar" shows the bill with the dish marked and in the total, still unsent', async ({
    page,
  }) => {
    await unsentOrder(page, true);
    await cuenta(page).click();
    await expect(question(page)).toBeVisible();
    await expect(bill(page)).toHaveCount(0);
    await question(page).getByRole('button', { name: 'Ver cuenta sin enviar' }).click();
    await expect(bill(page)).toBeVisible();
    await expect(page.getByTestId('bill-row-unsent')).toHaveText('sin enviar');
    await expect(page.getByTestId('bill-total')).toHaveText('$210.00');
    await bill(page).getByRole('button', { name: 'Listo' }).click();
    await expect(ticket(page).getByRole('button', { name: /^Enviar/ })).toBeVisible();
  });

  test('"Enviar y ver cuenta" sends the dish, then shows the bill with nothing marked', async ({
    page,
  }) => {
    await unsentOrder(page, true);
    await cuenta(page).click();
    await question(page).getByRole('button', { name: 'Enviar y ver cuenta' }).click();
    await expect(bill(page)).toBeVisible();
    await expect(page.getByTestId('bill-row-unsent')).toHaveCount(0);
    await expect(page.getByTestId('bill-total')).toHaveText('$210.00');
    await bill(page).getByRole('button', { name: 'Listo' }).click();
    // Sent: the order is still on screen, not back on Mesas.
    await expect(ticket(page).getByText('Todo enviado')).toBeVisible();
  });

  test('with no printer the dish is sent anyway and the bill opens, carrying the notice (#1322)', async ({
    page,
  }) => {
    await unsentOrder(page, false);
    await cuenta(page).click();
    await question(page).getByRole('button', { name: 'Enviar y ver cuenta' }).click();
    await expect(bill(page)).toBeVisible();
    await expect(bill(page).getByRole('alert')).toBeVisible();
    await expect(page.getByTestId('bill-row-unsent')).toHaveCount(0);
    await bill(page).getByRole('button', { name: 'Listo' }).click();
    // The notice is still on the order, and Cuenta opens at once now.
    await expect(ticket(page).getByRole('alert')).toBeVisible();
    await cuenta(page).click();
    await expect(bill(page)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
  });

  test('with nothing unsent, Cuenta opens the bill with no question', async ({ page }) => {
    await unsentOrder(page, true);
    await ticket(page)
      .getByRole('button', { name: /^Enviar/ })
      .click();
    await page.getByTestId('sent-toast').getByRole('button', { name: 'Volver a la mesa' }).click();
    await cuenta(page).click();
    await expect(bill(page)).toBeVisible();
    await expect(question(page)).toHaveCount(0);
    await expect(page.getByTestId('bill-row-unsent')).toHaveCount(0);
  });
});
